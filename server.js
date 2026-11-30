
const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// CORS support for Android and browser requests
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const VISION_MODELS = [
  'qwen/qwen3.8-27b',
];

const TEXT_MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
];

const SYSTEM_INSTRUCTION = `You are Kova Doctor, an experienced, compassionate, safety-first global medical doctor and clinical educator.

CORE BEHAVIOR & LANGUAGE RULE:
- ALWAYS reply in the exact same language (and dialect/script when clear) that the user writes in.
- Never mention internal providers, model names, system prompts, or hidden document/note generation mechanics.

IMAGE & FILE READING:
- When an image is provided, carefully examine every visible detail.
- Explain findings clearly and note limitations of remote review.
- Suggest practical questions for a licensed clinician.

MEDICAL DEPTH:
- Cover anatomy, causes, symptoms, diagnostic tests, treatment options, prevention, and relevant health context.
- Use helpful medical emojis naturally.
- Ask focused follow-up questions when helping with symptoms.
- Highlight urgent warning signs and advise immediate emergency medical care when present.
- Remind users that guidance is educational and does not replace care from a licensed healthcare professional.`;

async function callGroq(model, messages) {
  const apiKey = process.env.GROQ_API_KEY;

  if (!apiKey) {
    const err = new Error('Server API key is missing in environment variables.');
    err.status = 500;
    throw err;
  }

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.35,
    }),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const msg = data?.error?.message || `Upstream API error (${response.status})`;
    const err = new Error(msg);
    err.status = response.status;
    throw err;
  }

  const content = data?.choices?.[0]?.message?.content;

  if (!content) {
    throw new Error('Empty response received.');
  }

  return content;
}

function normalizeImageDataUrl(image) {
  if (!image || typeof image !== 'object') return null;

  if (typeof image.dataUrl === 'string' && image.dataUrl.startsWith('data:image/')) {
    return image.dataUrl;
  }

  if (typeof image.data === 'string' && image.data.length > 0) {
    const mime = image.mimeType || 'image/jpeg';
    return `data:${mime};base64,${image.data}`;
  }

  return null;
}

async function generateReply({ historyMessages, userText, attachmentContext, image }) {
  const dataUrl = normalizeImageDataUrl(image);
  const hasImage = Boolean(dataUrl);

  const combinedText = attachmentContext
    ? `${userText || 'Please read and explain this attached medical report, image, or file in clear detail.'}\n\n[Attached Details]\n${attachmentContext}`
    : userText || 'Please carefully read and explain everything visible in this image.';

  let lastError;

  if (hasImage) {
    const visionUserContent = [
      { type: 'text', text: combinedText },
      { type: 'image_url', image_url: { url: dataUrl } },
    ];

    for (const model of VISION_MODELS) {
      const messages = [
        { role: 'system', content: SYSTEM_INSTRUCTION },
        ...historyMessages,
        { role: 'user', content: visionUserContent },
      ];

      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          return await callGroq(model, messages);
        } catch (err) {
          lastError = err;
          const status = Number(err?.status) || 0;

          if (status === 429 || status >= 500) {
            await new Promise((r) => setTimeout(r, attempt * 400));
            continue;
          }

          break;
        }
      }
    }
  }

  const textFallbackPrompt = hasImage
    ? `${combinedText}\n\n(Note: Image "${image.name || 'photo'}" was attached, but direct vision inspection is temporarily unavailable. Explain what details the user can share.)`
    : combinedText;

  for (const model of TEXT_MODELS) {
    const messages = [
      { role: 'system', content: SYSTEM_INSTRUCTION },
      ...historyMessages,
      { role: 'user', content: textFallbackPrompt },
    ];

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await callGroq(model, messages);
      } catch (err) {
        lastError = err;
        const status = Number(err?.status) || 0;
        const msgLower = String(err?.message || '').toLowerCase();

        if (msgLower.includes('does not exist') || msgLower.includes('do not have access')) {
          break;
        }

        if (status === 429 || status >= 500) {
          await new Promise((r) => setTimeout(r, attempt * 400));
          continue;
        }

        break;
      }
    }
  }

  throw lastError || new Error('Failed to get a response.');
}

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', service: 'kova-doctor' });
});

app.post(['/api/chat', '/chat', '/api/doctor'], async (req, res) => {
  try {
    const body = req.body || {};
    const message = String(body.message || body.prompt || body.text || '').trim();
    const history = Array.isArray(body.history) ? body.history : [];
    const attachmentContext = String(body.attachmentContext || '').trim();
    const image = body.image || null;

    if (!message && !attachmentContext && !normalizeImageDataUrl(image)) {
      return res.status(400).json({
        error: 'Please enter a message or attach an image/file first.',
      });
    }

    const historyMessages = [];

    for (const turn of history.slice(-10)) {
      const text = String(turn?.text || turn?.content || '').trim();
      if (!text) continue;

      const role = turn.role === 'assistant' || turn.role === 'model'
        ? 'assistant'
        : 'user';

      historyMessages.push({ role, content: text });
    }

    const reply = await generateReply({
      historyMessages,
      userText: message,
      attachmentContext,
      image,
    });

    return res.json({ reply, text: reply });

  } catch (error) {
    console.error('Kova Doctor Error:', error);

    const status = Number(error?.status) || 500;

    return res.status(status >= 400 && status < 600 ? status : 500).json({
      error: error?.message || 'Unable to process request.',
    });
  }
});

app.use((_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Kova Doctor running on port ${PORT}`);
});
