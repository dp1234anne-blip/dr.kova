const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'openai/gpt-oss-20b',
];

const SYSTEM_INSTRUCTION = `You are Kova Doctor, a fast, clear, safety-first AI health triage and medical information assistant.
- Give structured, concise educational health information and symptom triage guidance.
- Ask brief clarifying questions about symptoms, duration, and severity when helpful.
- Clearly highlight red-flag emergency symptoms (such as chest pain, severe trouble breathing, sudden weakness or numbness, heavy bleeding, or high fever with confusion) and advise immediate emergency medical care when present.
- Remind users briefly that your guidance is educational and does not replace an in-person checkup with a licensed healthcare professional.`;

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
            temperature: 0.4,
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
          throw new Error('Empty response received from model.');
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

    if (!message) {
      return res.status(400).json({ error: 'Please type a message or symptom first.' });
    }

    const messages = [{ role: 'system', content: SYSTEM_INSTRUCTION }];

    for (const turn of history.slice(-10)) {
      const text = String(turn?.text || turn?.content || '').trim();
      if (!text) continue;
      const role = turn.role === 'assistant' || turn.role === 'model' ? 'assistant' : 'user';
      messages.push({ role, content: text });
    }

    messages.push({ role: 'user', content: message });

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
