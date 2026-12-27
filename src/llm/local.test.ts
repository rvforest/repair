import { describe, expect, it } from 'vitest';
import { createLLMProvider } from './index';
import { LocalProvider } from './local';
import { Config } from '../types';

describe('local model selection', () => {
  it.each([undefined, '', '   '])('requires an explicit model (%s)', (model) => {
    expect(() => createLLMProvider({ provider: 'local', model })).toThrow('REPAIR_MODEL=llama2');
    expect(() => new LocalProvider('', model).modelName).toThrow('REPAIR_MODEL=llama2');
  });

  it('uses the selected local model', () => {
    expect(createLLMProvider({ provider: 'local', model: 'qwen3.5:4b' }).modelName).toBe('qwen3.5:4b');
  });

  it('trims the selected model', () => {
    expect(createLLMProvider({ provider: 'local', model: '  qwen3.5:4b  ' }).modelName).toBe('qwen3.5:4b');
  });

  it.each([42, false, null, {}])('reports guidance for invalid config model %s', (model) => {
    const config = { provider: 'local', model } as unknown as Config;
    expect(() => createLLMProvider(config)).toThrow('REPAIR_MODEL=llama2');
  });
});
