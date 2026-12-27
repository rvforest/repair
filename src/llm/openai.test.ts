import fetch from 'node-fetch';
import { expect, it, vi } from 'vitest';
import { OpenAIProvider } from './openai';

vi.mock('node-fetch', () => ({ default: vi.fn() }));

it.each([undefined, 'gpt-5.4-mini'])('selects reasoning settings for model override %s', async (model) => {
  vi.mocked(fetch).mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      choices: [{ message: { content: JSON.stringify({
        explanation: 'Unknown command.', directFixes: [], debugSteps: [],
      }) } }],
    }),
  } as never);
  const provider = new OpenAIProvider('test', model);
  await provider.analyze({ command: 'git stats', output: 'Unknown command.' });
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.body));
  expect(body.model).toBe(model ?? 'gpt-6-luna');
  expect(body.reasoning_effort).toBe(model ? undefined : 'none');
});
