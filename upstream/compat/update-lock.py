"""Cross-process lifecycle lock. OS releases it even after process termination."""
from contextlib import contextmanager
import os
from pathlib import Path
import stat


# Win32 IsReparseTagNameSurrogate(tag) bit (0x20000000) distinguishes path-
# redirecting reparse points (symlinks 0xA000000C, junctions/mount points
# 0xA0000003) from transparent storage/sync filters (WOF/CompactOS 0x80000017,
# OneDrive Cloud Files 0x9000xxxx, deduplication 0x80000013).
_REPARSE_ATTR = getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0x400)
_REPARSE_NAME_SURROGATE = 0x20000000
_LINK_REPARSE_TAGS = frozenset((
    getattr(stat, 'IO_REPARSE_TAG_SYMLINK', 0xA000000C),
    getattr(stat, 'IO_REPARSE_TAG_MOUNT_POINT', 0xA0000003),
))


def linked(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    if stat.S_ISLNK(info.st_mode):
        return True
    attrs = getattr(info, 'st_file_attributes', 0)
    if not (attrs & _REPARSE_ATTR):
        return False
    tag = getattr(info, 'st_reparse_tag', 0)
    if not tag:
        # Fail closed when st_reparse_tag is unavailable on a reparse point.
        return True
    return bool(tag & _REPARSE_NAME_SURROGATE) or tag in _LINK_REPARSE_TAGS


@contextmanager
def lifecycle_lock(target):
    path = Path(target).parent / '.antigravity-pulse-update.lock'
    path.parent.mkdir(parents=True, exist_ok=True)
    if linked(path):
        raise ValueError('Linked lifecycle lock is unsupported')
    handle = os.open(path, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    acquired = False
    try:
        if os.fstat(handle).st_size == 0:
            os.write(handle, b'0')
        os.lseek(handle, 0, os.SEEK_SET)
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(handle, msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise FileExistsError('Another lifecycle operation is running') from error
        acquired = True
        yield
    finally:
        if acquired:
            os.lseek(handle, 0, os.SEEK_SET)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(handle, msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_UN)
        os.close(handle)
    # Never unlink: deleting/recreating a locked inode admits a second writer.
