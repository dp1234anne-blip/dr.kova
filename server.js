const express = require('express');
const path = require('path');
const { GoogleGenAI } = require('@google/genai');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];

const SYSTEM_INSTRUCTION = `You are Kova Doctor, a supportive, safety-first AI health triage and medical information assistant.
- Provide clear, structured educational health information and symptom triage guidance.
- Ask concise clarifying questions about symptoms, duration, and severity when helpful.
- Clearly highlight red-flag emergency symptoms (such as chest pain, severe difficulty breathing, sudden weakness/numbness, heavy bleeding, or high fever with confusion) and advise immediate emergency medical care when present.
- Remind users briefly that you provide educational guidance and do not replace an in-person evaluation by a licensed healthcare professional.`;

async function generateWithFallback(contents, systemInstruction) {
  let lastError;

  for (const model of MODELS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await ai.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction: systemInstruction || SYSTEM_INSTRUCTION,
          },
        });
      } catch (err) {
        lastError = err;
        const status = err?.status || err?.code;
        console.warn(`[${model}] Attempt ${attempt} failed (${status || 'error'}):`, err.message);

        if (status === 503 || status === 429) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
          continue;
        }
        break;
      }
    }
  }

  throw lastError;
}

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.post('/api/chat', async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
    }

    const { message, history, image, systemPrompt } = req.body;

    if (!message && !image) {
      return res.status(400).json({ error: 'Please provide a message or an image.' });
    }

    const contents = [];

    if (Array.isArray(history)) {
      for (const turn of history) {
        if (!turn?.role || !turn?.text) continue;
        const role = turn.role === 'model' ? 'model' : 'user';
        // Avoid consecutive duplicate roles or trailing model turn before user message
        if (contents.length > 0 && contents[contents.length - 1].role === role) {
          contents[contents.length - 1].parts.push({ text: String(turn.text) });
        } else {
          contents.push({ role, parts: [{ text: String(turn.text) }] });
        }
      }
      // Gemini 3 enforces that history does not end with a model turn before the new user turn
      while (contents.length > 0 && contents[contents.length - 1].role === 'model') {
        contents.pop();
      }
    }

    const userParts = [];
    if (message) {
      userParts.push({ text: String(message) });
    }
    if (image && image.data && image.mimeType) {
      userParts.push({
        inlineData: {
          data: image.data,
          mimeType: image.mimeType,
        },
      });
    }

    if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
      contents[contents.length - 1].parts.push(...userParts);
    } else {
      contents.push({ role: 'user', parts: userParts });
    }

    const response = await generateWithFallback(contents, systemPrompt);
    const reply = response.text || 'No response generated. Please try again.';

    return res.json({ reply });
  } catch (error) {
    console.error('Kova Doctor API Error:', error);
    const status = error?.status || 500;
    const message =
      status === 503
        ? 'AI servers are temporarily busy. Please try again in a few seconds.'
        : status === 429
        ? 'Rate limit reached. Please wait a moment and try again.'
        : error?.message || 'Unexpected server error.';

    return res.status(status).json({ error: message });
  }
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Kova Doctor running on port ${PORT}`);
});
