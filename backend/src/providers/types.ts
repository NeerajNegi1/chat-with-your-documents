export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * The only two things the app needs from a model vendor. Keeping this surface tiny means
 * swapping OpenAI for Bedrock (or a local model) touches one file.
 */
export interface AIProvider {
  readonly name: string;
  /** Returns one vector per input, in order. */
  embed(texts: string[]): Promise<number[][]>;
  /** Returns the model's text reply. When json is true the model is asked for a JSON object. */
  chat(messages: ChatMessage[], opts?: { json?: boolean; maxTokens?: number }): Promise<string>;
}
