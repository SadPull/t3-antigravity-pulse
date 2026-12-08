import test from 'node:test';
import assert from 'node:assert/strict';
import {
  listHandoffModels,
  spawnHandoffConversation,
  buildIncomingHandoffPrompt,
  formatTaskAddress,
  resolveModelSelection,
} from '../handoff.mjs';

const SOURCE_CID = '11111111-1111-4111-8111-111111111111';
const NEW_CID = '22222222-2222-4222-8222-222222222222';

test('listHandoffModels reads live clientModelConfigs and inherits current session planModel', async () => {
  const client = {
    async call(method) {
      if (method === 'GetUserStatus') {
        return {
          userStatus: {
            cascadeModelConfigData: {
              defaultOverrideModelConfig: { modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' } },
              clientModelConfigs: [
                { label: 'Gemini 4 Neon (High)', tagTitle: 'New', modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' } },
                { label: 'Gemini 4 Neon (XHigh)', tagTitle: 'New', modelOrAlias: { model: 'MODEL_PLACEHOLDER_M535' } },
                { label: 'Gemini 4 Neon (High)', tagTitle: 'New', modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' } },
                { label: 'Claude Opus 5.5', tagTitle: 'Paid Pro', disabled: true, modelOrAlias: { model: 'MODEL_PLACEHOLDER_M538' } },
              ],
            },
          },
        };
      }
      if (method === 'GetCascadeTrajectory') {
        return {
          trajectory: {
            steps: [{ userInput: { userConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M535' } } } }],
          },
        };
      }
      return {};
    },
  };
  const res = await listHandoffModels({ client, conversationId: SOURCE_CID });
  assert.equal(res.ok, true);
  assert.equal(res.models.length, 3);
  assert.equal(res.models[0].tag, 'New');
  assert.equal(res.models[2].tag, 'Paid Pro');
  assert.equal(res.models[2].disabled, true);
  assert.equal(res.defaultModelId, 'MODEL_PLACEHOLDER_M532');
  assert.equal(res.currentModelId, 'MODEL_PLACEHOLDER_M535');
});

test('spawnHandoffConversation creates same-project/same-worktree conversation via ConversationService/CreateConversation', async () => {
  const calls = [];
  const client = {
    async call(method, body) {
      calls.push({ kind: 'ls', method, body });
      if (method === 'GetUserStatus') {
        return {
          userStatus: {
            cascadeModelConfigData: {
              defaultOverrideModelConfig: { modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' } },
              clientModelConfigs: [
                { label: 'Gemini 4 Neon (High)', modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' } },
                { label: 'Gemini 4 Carbon (High)', modelOrAlias: { model: 'MODEL_PLACEHOLDER_M427' } },
              ],
            },
          },
        };
      }
      if (method === 'GetCascadeTrajectory') {
        return {
          trajectory: {
            metadata: {
              workspaces: [{
                workspaceFolderAbsoluteUri: 'file:///Users/alice/Code/antigrative-dashboard',
                branchName: 'dev',
                repository: { computedName: 'wycocoyu/agy-context-dashboard' },
              }],
            },
            steps: [{ userInput: { userConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M532' } } } }],
          },
        };
      }
      throw new Error('unexpected ls call: ' + method);
    },
    async callConversation(method, body) {
      calls.push({ kind: 'conv', method, body });
      if (method === 'GetConversation') {
        return {
          id: SOURCE_CID,
          metadata: { projectId: 'proj-123', environmentId: 'env-wt-9' },
          annotations: { title: '1206 | 功能 | Issue 214' },
        };
      }
      if (method === 'CreateConversation') {
        return {
          conversation: {
            id: NEW_CID,
            annotations: { title: body.title },
          },
        };
      }
      throw new Error('unexpected conv call: ' + method);
    },
  };

  const res = await spawnHandoffConversation({
    client,
    sourceConversationId: SOURCE_CID,
    goal: '继续验证 /Users/alice/secret.env token=sk-secret1234567890',
    model: 'MODEL_PLACEHOLDER_M427',
    locale: 'zh-CN',
  });

  assert.equal(res.ok, true);
  assert.equal(res.conversationId, NEW_CID);
  assert.equal(res.method, 'CreateConversation');
  assert.equal(res.modelId, 'MODEL_PLACEHOLDER_M427');
  assert.equal(res.modelLabel, 'Gemini 4 Carbon (High)');
  assert.equal(res.url, `conversation://${NEW_CID}`);

  const createCall = calls.find(c => c.kind === 'conv' && c.method === 'CreateConversation');
  assert.ok(createCall);
  assert.equal(createCall.body.projectId, 'proj-123');
  assert.equal(createCall.body.environmentId, 'env-wt-9');
  assert.equal(createCall.body.model, 'MODEL_PLACEHOLDER_M427');
  const promptText = createCall.body.prompt[0].text;
  assert.match(promptText, /\[会话移交\]\n\n交接目的：继续验证 ~\/secret\.env token=\[REDACTED\]\n\n接手要求：/);
  assert.doesNotMatch(promptText, /agy-handoff/);
  assert.match(promptText, /transcript_full\.jsonl/);
  assert.match(promptText, /Commit SHA/);
  assert.match(promptText, /\n\n上下文信息：\n/);
  assert.match(promptText, new RegExp(`- 原会话 ID：${SOURCE_CID}`));
  assert.match(promptText, new RegExp(`- 会话链接：conversation://${SOURCE_CID}`));
  assert.match(promptText, /- 任务地址：~\/Code\/antigrative-dashboard \(branch: dev, repo: wycocoyu\/agy-context-dashboard\)/);
  assert.match(promptText, new RegExp(`- 对话记录：~/.gemini/antigravity/brain/${SOURCE_CID}/.system_generated/logs/transcript.jsonl`));
  assert.doesNotMatch(promptText, /锚点|錨點|\/Users\/alice|sk-secret1234567890/);
});

test('spawnHandoffConversation falls back to agy-spawn RPCs (StartCascade + SendUserCascadeMessage) when CreateConversation fails', async () => {
  const calls = [];
  const client = {
    async call(method, body) {
      calls.push({ method, body });
      if (method === 'GetUserStatus') {
        return {
          userStatus: {
            cascadeModelConfigData: {
              clientModelConfigs: [{ label: 'Gemini 4 Neon (XHigh)', modelOrAlias: { model: 'MODEL_PLACEHOLDER_M535' } }],
            },
          },
        };
      }
      if (method === 'GetCascadeTrajectory') {
        return {
          trajectory: {
            metadata: {
              workspaces: [{
                workspaceFolderAbsoluteUri: 'file:///Users/bob/repo',
                branchName: 'main',
                projectId: 'proj-fallback',
              }],
            },
            steps: [],
          },
        };
      }
      if (method === 'StartCascade') return { cascadeId: NEW_CID };
      if (method === 'SendUserCascadeMessage') return { ok: true };
      return {};
    },
    async callConversation(method) {
      if (method === 'GetConversation') return { metadata: { projectId: 'proj-fallback' } };
      if (method === 'CreateConversation') throw new Error('HTTP 400 unsupported model');
      if (method === 'UpdateConversation') return { ok: true };
      return {};
    },
  };

  const res = await spawnHandoffConversation({
    client,
    sourceConversationId: SOURCE_CID,
    goal: '',
    model: 'Gemini 4 Neon (XHigh)',
    locale: 'zh-CN',
  });

  assert.equal(res.ok, true);
  assert.equal(res.method, 'StartCascade');
  assert.equal(res.conversationId, NEW_CID);
  const startCall = calls.find(c => c.method === 'StartCascade');
  assert.deepEqual(startCall.body.workspaceUris, ['file:///Users/bob/repo']);
  assert.deepEqual(startCall.body.projectEnvConfig, { projectId: 'proj-fallback' });
  const sendCall = calls.find(c => c.method === 'SendUserCascadeMessage');
  assert.equal(sendCall.body.cascadeId, NEW_CID);
  assert.equal(sendCall.body.cascadeConfig.plannerConfig.planModel, 'MODEL_PLACEHOLDER_M535');
  assert.match(sendCall.body.items[0].text, /交接目的：继续/);
});

test('formatTaskAddress, buildIncomingHandoffPrompt, and resolveModelSelection cover defaults and edge inputs', () => {
  assert.equal(
    formatTaskAddress({ workspaceUri: 'file:///Users/dev/app', branchName: 'feat/x', repoName: 'org/app' }),
    '~/app (branch: feat/x, repo: org/app)',
  );
  const enPrompt = buildIncomingHandoffPrompt({ sourceConversationId: SOURCE_CID, goal: '', taskAddress: '~/app', locale: 'en' });
  assert.match(enPrompt, /\[Session Handoff\]\n\nHandoff goal: Continue\n\nTakeover steps:/);
  assert.doesNotMatch(enPrompt, /agy-handoff/);
  assert.match(enPrompt, /transcript_full\.jsonl/);
  assert.match(enPrompt, /\n\nContext info:\n/);
  assert.match(enPrompt, new RegExp(`- Source session ID: ${SOURCE_CID}`));
  assert.match(enPrompt, /- Task address: ~\/app/);
  assert.doesNotMatch(enPrompt, /anchor/i);
  const enSkillPrompt = buildIncomingHandoffPrompt({ sourceConversationId: SOURCE_CID, goal: '', taskAddress: '~/app', locale: 'en', useSkill: true });
  assert.match(enSkillPrompt, /\[Session Handoff · agy-handoff\]/);
  assert.match(enSkillPrompt, /bundled agy-handoff skill/);
  assert.deepEqual(resolveModelSelection('carbon high', [{ id: 'MODEL_PLACEHOLDER_M427', label: 'Gemini 4 Carbon (High)' }]), {
    id: 'MODEL_PLACEHOLDER_M427',
    label: 'Gemini 4 Carbon (High)',
  });
});
