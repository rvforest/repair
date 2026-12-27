import { AnalysisRequest, AnalysisResponse } from '../types';
import { AnalysisOptions, ChatCompletionUsage, LLMProvider, MAX_ANALYSIS_COMPLETION_TOKENS, readProviderErrorDetail, reportTokenUsage } from './base';
import { buildAnalysisPrompt, parseAnalysisResponse } from './prompt';

interface OpenAICompatibleChatResponse {
  usage?: ChatCompletionUsage;
  choices: Array<{
    message?: {
      content?: string;
    };
  }>;
}

export class LocalProvider extends LLMProvider {
  protected readonly defaultModel = '';

  get modelName(): string {
    return requireLocalModel(this.model);
  }

  async analyze(request: AnalysisRequest, options?: AnalysisOptions): Promise<AnalysisResponse> {
    const model = this.modelName;

    if (!this.baseURL) {
      throw new Error('Base URL is required for local model provider');
    }

    const baseURL = this.resolveBaseURL(this.baseURL, true);
    const prompt = buildAnalysisPrompt(request);

    // Use OpenAI-compatible API format (works with Ollama, LM Studio, etc.)
    const response = await this.request(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'system',
            content: prompt.system,
          },
          {
            role: 'user',
            content: prompt.user,
          },
        ],
        temperature: 0.3,
        max_tokens: MAX_ANALYSIS_COMPLETION_TOKENS,
      }),
    }, options);

    if (!response.ok) {
      throw this.buildHttpError('Local model', response.status, response.statusText, await readProviderErrorDetail(response));
    }

    const data = (await response.json()) as OpenAICompatibleChatResponse;
    reportTokenUsage(options, data.usage?.prompt_tokens, data.usage?.completion_tokens, data.usage?.total_tokens);
    const content = data.choices[0]?.message?.content;

    if (!content && !options?.requireStructuredResponse) {
      throw new Error('No response from local model');
    }

    return parseAnalysisResponse(content ?? '', options?.requireStructuredResponse);
  }
}

export function requireLocalModel(model: unknown): string {
  if (typeof model !== 'string' || !model.trim()) {
    throw new Error('Choose an installed local model with REPAIR_MODEL (for example, REPAIR_MODEL=llama2), or set model in the Repair config file.');
  }
  return model.trim();
}
