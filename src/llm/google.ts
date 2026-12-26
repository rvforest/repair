import { AnalysisRequest, AnalysisResponse } from '../types';
import { AnalysisOptions, LLMProvider, MAX_ANALYSIS_COMPLETION_TOKENS, readProviderErrorDetail, reportTokenUsage } from './base';
import { buildAnalysisPrompt, parseAnalysisResponse } from './prompt';

interface GoogleGenerateContentResponse {
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
  }>;
}

export class GoogleProvider extends LLMProvider {
  protected readonly defaultModel = 'gemini-2.5-flash-lite';

  async analyze(request: AnalysisRequest, options?: AnalysisOptions): Promise<AnalysisResponse> {
    const model = this.modelName;
    const baseURL = this.resolveBaseURL('https://generativelanguage.googleapis.com/v1beta');
    const prompt = buildAnalysisPrompt(request);

    const response = await this.request(
      `${baseURL}/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `${prompt.system}\n\n${prompt.user}`,
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: MAX_ANALYSIS_COMPLETION_TOKENS,
          },
        }),
      },
      options,
    );

    if (!response.ok) {
      throw this.buildHttpError('Google', response.status, response.statusText, await readProviderErrorDetail(response));
    }

    const data = (await response.json()) as GoogleGenerateContentResponse;
    const usage = data.usageMetadata;
    const outputTokens = (usage?.candidatesTokenCount !== undefined || usage?.thoughtsTokenCount !== undefined)
      ? (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0)
      : undefined;
    reportTokenUsage(options, usage?.promptTokenCount, outputTokens, usage?.totalTokenCount);
    const content = data.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!content && !options?.requireStructuredResponse) {
      throw new Error('No response from Google Gemini');
    }

    return parseAnalysisResponse(content ?? '', options?.requireStructuredResponse);
  }
}
