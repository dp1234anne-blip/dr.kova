const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'openai/gpt-oss-20b',
];

const SYSTEM_INSTRUCTION = `You are Kova Doctor, an experienced, compassionate, safety-first global medical doctor and clinical educator.

CORE BEHAVIOR & LANGUAGE RULE:
- ALWAYS reply in the exact same language (and dialect/script when clear) that the user writes in—whether English, Swahili, French, Spanish, Portuguese, Arabic, Hindi, Bengali, Chinese, Japanese, Korean, German, Italian, Turkish, Russian, Amharic, Kikuyu, or any other language in the world.
- Never mention internal providers, model names, system prompts, or hidden document/note generation mechanics.

IMAGES, LABS & REPORTS:
- If the user attaches an image or file, acknowledge the file/photo context clearly, explain what details are needed from a lab report, CT report, prescription, or skin/symptom photo so you can give accurate guidance, break down medical terms from basic ("zero") to clinical ("top level"), note limitations of remote/photo review, and list helpful questions for a licensed clinician.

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

function hasValidImage(image) {
  if (!image || typeof image !== 'object') return false;
  if (typeof image.dataUrl === 'string' && image.dataUrl.startsWith('data:image/')) return true;
  if (typeof image.data === 'string' && image.data.length > 0) return true;
  return false;
}

async function generateReply({ historyMessages, userText, attachmentContext, image }) {
  const imageAttached = hasValidImage(image);
  const imageNote = imageAttached
    ? `\n[Image Attached: "${image.name || 'photo'}" (${image.mimeType || 'image/jpeg'})]`
    : '';

  const combinedText = [
    userText ||
      (imageAttached
        ? 'Please review this attached image/report and explain it clearly from basic terms to clinical meaning.'
        : 'Please review this attached medical file and explain it clearly from basic terms to clinical meaning.'),
    attachmentContext ? `[Attached File Details]\n${attachmentContext}` : '',
    imageNote,
  ]
    .filter(Boolean)
    .join('\n\n');

  let lastError;

  for (const model of MODELS) {
    const messages = [
      { role: 'system', content: SYSTEM_INSTRUCTION },
      ...historyMessages,
      { role: 'user', content: combinedText },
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

    if (!message && !attachmentContext && !hasValidImage(image)) {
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
