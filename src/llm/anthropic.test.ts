import fetch from 'node-fetch';
import { expect, it, vi } from 'vitest';
import { AnthropicProvider } from './anthropic';

vi.mock('node-fetch', () => ({ default: vi.fn() }));

it('reads Haiku 5.5 answer text after a thinking block', async () => {
  const answer = { explanation: 'Unknown command.', directFixes: [], debugSteps: [] };
  vi.mocked(fetch).mockResolvedValue({
    ok: true,
    json: async () => ({
      content: [
        { type: 'thinking', thinking: 'Reasoning' },
        { type: 'text', text: JSON.stringify(answer) },
      ],
    }),
  } as never);

  const provider = new AnthropicProvider('test');
  expect(provider.modelName).toBe('claude-haiku-5-5');
  const result = await provider.analyze({ command: 'git stats', output: 'Unknown command.' });
  expect(result.explanation).toBe(answer.explanation);
});
