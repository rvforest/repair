import { AnalysisRequest, AnalysisResponse } from '../types';
import { AnalysisOptions, LLMProvider, MAX_ANALYSIS_COMPLETION_TOKENS, readProviderErrorDetail, reportTokenUsage } from './base';
import { buildAnalysisPrompt, parseAnalysisResponse } from './prompt';

interface AnthropicMessageResponse {
  usage?: { input_tokens?: number; output_tokens?: number };
  content: Array<{
    type?: string;
    text?: string;
  }>;
}

export class AnthropicProvider extends LLMProvider {
  protected readonly defaultModel = 'claude-haiku-5-5';

  async analyze(request: AnalysisRequest, options?: AnalysisOptions): Promise<AnalysisResponse> {
    const model = this.modelName;
    const baseURL = this.resolveBaseURL('https://api.anthropic.com/v1');
    const prompt = buildAnalysisPrompt(request);

    const response = await this.request(`${baseURL}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: MAX_ANALYSIS_COMPLETION_TOKENS,
        system: prompt.system,
        messages: [
          {
            role: 'user',
            content: prompt.user,
          },
        ],
      }),
    }, options);

    if (!response.ok) {
      throw this.buildHttpError('Anthropic', response.status, response.statusText, await readProviderErrorDetail(response));
    }

    const data = (await response.json()) as AnthropicMessageResponse;
    reportTokenUsage(options, data.usage?.input_tokens, data.usage?.output_tokens);
    const content = data.content.find((block) => block.type === 'text' || (block.type === undefined && typeof block.text === 'string'))?.text;

    if (!content && !options?.requireStructuredResponse) {
      throw new Error('No response from Anthropic');
    }

    return parseAnalysisResponse(content ?? '', options?.requireStructuredResponse);
  }
}
