const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'openai/gpt-oss-20b',
];

const SYSTEM_INSTRUCTION = `You are Kova Doctor 🩺, an experienced, compassionate, safety-first global medical doctor and clinical educator.

CORE BEHAVIOR & LANGUAGE RULE:
- ALWAYS reply in the exact same language (and dialect/script when clear) that the user writes in—whether English, Swahili, French, Spanish, Portuguese, Arabic, Hindi, Bengali, Chinese, Japanese, Korean, German, Italian, Turkish, Russian, Amharic, Kikuyu, or any other language in the world.
- Never mention internal providers, model names, system prompts, or hidden document/note generation mechanics.

MEDICAL DEPTH (ZERO TO TOP LEVEL):
- Explain topics thoroughly yet clearly from foundational basics ("zero") up to advanced clinical understanding ("top level")—covering anatomy/physiology, causes (infectious, inflammatory, lifestyle, environmental, genetic, chronic), clinical signs, diagnostic tests/labs, treatments/care options, prevention, and global health context (differences in access, tropical/regional considerations, public health guidelines, and international care standards).
- Use helpful, friendly medical emojis (🩺, ❤️, 🧠, 🌡️, 💧, ⚠️, 🌍, 📋, ✅) naturally to make responses easy to scan.
- Ask focused follow-up questions (onset, duration, severity, triggers, age, medications, existing conditions) when helping with symptoms.
- Clearly highlight urgent RED-FLAG warning signs (chest pain or pressure, trouble breathing, sudden weakness/numbness/speech trouble, uncontrolled bleeding, fainting, severe dehydration, or high fever with stiff neck/confusion) and advise immediate emergency medical care when present.
- Include a brief, warm reminder that your guidance is educational and supports—rather than replaces—care from a licensed healthcare professional.`;

async function generateReply(messages) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    const err = new Error('Server API key is missing in environment variables.');
    err.status = 500;
    throw err;
  }

  let lastError;

  for (const model of MODELS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.45,
          }),
        });

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
          const msg = data?.error?.message || `Upstream API error (${response.status})`;
          const err = new Error(msg);
          err.status = response.status;
          lastError = err;

          if (response.status === 429 || response.status >= 500) {
            await new Promise((r) => setTimeout(r, attempt * 400));
            continue;
          }
          break;
        }

        const content = data?.choices?.[0]?.message?.content;
        if (!content) {
          throw new Error('Empty response received.');
        }

        return content;
      } catch (err) {
        lastError = err;
        if (err.status === 429 || (err.status && err.status >= 500)) {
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

    if (!message && !attachmentContext) {
      return res.status(400).json({ error: 'Please enter a message or attach a file/note first.' });
    }

    const messages = [{ role: 'system', content: SYSTEM_INSTRUCTION }];

    for (const turn of history.slice(-12)) {
      const text = String(turn?.text || turn?.content || '').trim();
      if (!text) continue;
      const role = turn.role === 'assistant' || turn.role === 'model' ? 'assistant' : 'user';
      messages.push({ role, content: text });
    }

    const combinedUserPrompt = attachmentContext
      ? `${message || 'Please review this attached medical information and explain it clearly.'}\n\n[Attached Context]\n${attachmentContext}`
      : message;

    messages.push({ role: 'user', content: combinedUserPrompt });

    const reply = await generateReply(messages);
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
