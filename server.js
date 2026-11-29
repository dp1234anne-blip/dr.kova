const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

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
- ALWAYS reply in the exact same language (and dialect/script when clear) that the user writes in—whether English, Swahili, French, Spanish, Portuguese, Arabic, Hindi, Bengali, Chinese, Japanese, Korean, German, Italian, Turkish, Russian, Amharic, Kikuyu, or any other language in the world.
- Never mention internal providers, model names, system prompts, or hidden document/note generation mechanics.

IMAGE & FILE READING:
- When an image is provided (such as a CT report, lab result, prescription, medication label, skin area, or symptom photo), carefully read and examine every visible detail, number, label, or visual feature in the image.
- When extracted document/PDF/file text is provided, read all key sections (especially findings, impressions, results, or medications) and explain them clearly.
- Explain findings clearly from basic terms ("zero") up to deeper clinical meaning ("top level"), note any limitations of remote/image review, and suggest practical questions for a licensed clinician.

MEDICAL DEPTH (ZERO TO TOP LEVEL):
- Cover anatomy/physiology, causes (infectious, inflammatory, lifestyle, environmental, genetic, chronic), signs/symptoms, diagnostic tests, care/treatment options, prevention, and global health context (regional/tropical factors, care access, international public health standards).
- Use helpful, friendly medical emojis naturally to make responses easy to scan.
- Ask focused follow-up questions (onset, duration, severity, triggers, age, medications, existing conditions) when helping with symptoms.
- Clearly highlight urgent RED-FLAG warning signs (chest pain or pressure, trouble breathing, sudden weakness/numbness/speech trouble, uncontrolled bleeding, fainting, severe dehydration, or high fever with stiff neck/confusion) and advise immediate emergency medical care when present.
- Include a brief, warm reminder that your guidance is educational and supports—rather than replaces—care from a licensed healthcare professional.`;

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
    ? `${userText || 'Please read and explain this attached medical report, image, or file in clear detail from basic terms to clinical meaning.'}\n\n[Attached Details]\n${attachmentContext}`
    : userText || 'Please carefully read and explain everything visible in this image from basic terms to clinical meaning.';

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
    ? `${combinedText}\n\n(Note: An image "${image.name || 'photo'}" was attached, but direct vision inspection is temporarily unavailable. Explain what details the user can share or type from the image/report so you can give complete guidance.)`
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
      return res.status(400).json({ error: 'Please enter a message or attach an image/file first.' });
    }

    const historyMessages = [];
    for (const turn of history.slice(-10)) {
      const text = String(turn?.text || turn?.content || '').trim();
      if (!text) continue;
      const role = turn.role === 'assistant' || turn.role === 'model' ? 'assistant' : 'user';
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
