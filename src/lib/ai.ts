const API_BASE_URL = import.meta.env.VITE_BACKEND_URL || '';

/**
 * Calls the backend AI proxy. The OpenRouter key lives only on the server
 * (backend/.env -> OPENROUTER_API_KEY), never in the browser bundle.
 */
export async function generateAIResponse(prompt: string, systemPrompt?: string) {
  try {
    const response = await fetch(`${API_BASE_URL}/api/ai/chat`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, systemPrompt }),
    });

    if (!response.ok) {
      console.error('AI Request failed', response.status, await response.text());
      return 'Error: AI Node request failed. Please check credentials or API constraints.';
    }

    const data = await response.json();
    return data.content || 'AI generation resulted in an empty response.';
  } catch (error) {
    console.error('AI Error:', error);
    return 'Error: AI Node is offline or unreachable.';
  }
}

export async function polishText(text: string) {
  const prompt = `Rewrite the following text to be highly professional, polished, engaging, and clear. Correct any grammar mistakes. Only return the rewritten text, nothing else (no introductory text like 'Here is the rewrite:').\n\nText: ${text}`;
  return generateAIResponse(prompt);
}

export async function summarizeChat(messages: {sender: string, text: string}[]) {
  const history = messages.map(m => `${m.sender}: ${m.text}`).join('\n');
  const prompt = `Provide a concise, professional summary of the following chat history. Highlight the main topics discussed, key decisions made, and any action items. Format it nicely with markdown.\n\nChat History:\n${history}`;
  return generateAIResponse(prompt, "You are a professional AI secretary. Provide highly accurate and useful conversation summaries.");
}

export async function translateMessage(text: string, targetLang: string) {
  const prompt = `Translate the following text to ${targetLang}. Only return the translated text, nothing else (no explanations, no quotes).\n\nText: ${text}`;
  return generateAIResponse(prompt, `You are a professional translator. Translate accurately to ${targetLang}.`);
}

export async function detectLanguage(text: string) {
  const prompt = `Detect the language of the following text. Only return the language name (e.g., "Spanish", "French", "English"), nothing else.\n\nText: ${text}`;
  return generateAIResponse(prompt, "You are a language detection expert. Return only the language name.");
}
