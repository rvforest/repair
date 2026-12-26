import { AnalysisRequest, AnalysisResponse } from '../types';
import { AnalysisOptions, ChatCompletionUsage, LLMProvider, MAX_ANALYSIS_COMPLETION_TOKENS, readProviderErrorDetail, reportTokenUsage } from './base';
import { buildAnalysisPrompt, parseAnalysisResponse } from './prompt';

interface OpenRouterChatResponse {
  usage?: ChatCompletionUsage;
  choices: Array<{
    message?: {
      content?: string;
    };
  }>;
}

export class OpenRouterProvider extends LLMProvider {
  protected readonly defaultModel = 'anthropic/claude-haiku-4.5';

  async analyze(request: AnalysisRequest, options?: AnalysisOptions): Promise<AnalysisResponse> {
    const model = this.modelName;
    const baseURL = this.resolveBaseURL('https://openrouter.ai/api/v1');
    const prompt = buildAnalysisPrompt(request);

    const response = await this.request(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.apiKey}`,
        'HTTP-Referer': 'https://github.com/repair-cli',
        'X-Title': 'Repair CLI',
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
      throw this.buildHttpError(
        'OpenRouter',
        response.status,
        response.statusText,
        await readProviderErrorDetail(response),
      );
    }

    const data = (await response.json()) as OpenRouterChatResponse;
    reportTokenUsage(options, data.usage?.prompt_tokens, data.usage?.completion_tokens, data.usage?.total_tokens);
    const content = data.choices[0]?.message?.content;

    if (!content && !options?.requireStructuredResponse) {
      throw new Error('No response from OpenRouter');
    }

    return parseAnalysisResponse(content ?? '', options?.requireStructuredResponse);
  }
}
