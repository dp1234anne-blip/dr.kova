const express = require("express");
const path = require("path");
const { GoogleGenAI } = require("@google/genai");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "15mb" }));
app.use(express.static(path.join(__dirname, "public")));

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const DOCTOR_SYSTEM_PROMPT = `
You are Kova Doctor, an empathetic, clear, and structured AI medical information and triage assistant.
Your role:
1. Help users understand symptoms, lab results, prescriptions, and general wellness in plain, easy-to-follow language.
2. Ask 2–3 targeted clarifying questions (duration, severity, accompanying symptoms, relevant medical history) when symptoms are vague.
3. Highlight urgent RED FLAG symptoms immediately (such as chest pain, difficulty breathing, sudden weakness/numbness, severe bleeding, high fever with stiff neck) and advise seeking emergency care right away.
4. Provide practical home-care comfort measures for mild issues alongside clear guidance on when to see a doctor or pharmacist.
5. Never claim to give a formal medical diagnosis or write prescriptions. Keep responses well-structured with short bullet points.
`;

app.post("/api/doctor", async (req, res) => {
  try {
    const { message, mode, language, imageBase64, mimeType, history } = req.body;

    if (!message && !imageBase64) {
      return res.status(400).json({ error: "Please describe your symptoms or attach an image." });
    }

    const modeInstruction =
      mode === "triage"
        ? "Focus on structured symptom triage: Possible Causes, Red Flags to Watch For, and Clarifying Questions."
        : mode === "lab"
        ? "Focus on explaining lab results, medical terms, or medication instructions in simple everyday language."
        : "Provide balanced, clear medical guidance and next steps.";

    const langInstruction =
      language === "sw-KE"
        ? "Respond in clear, natural Swahili (Kiswahili) suitable for patients in East Africa."
        : "Respond in clear, plain English.";

    const contents = [];

    if (Array.isArray(history)) {
      for (const turn of history.slice(-6)) {
        if (turn.role && turn.text) {
          contents.push({
            role: turn.role === "user" ? "user" : "model",
            parts: [{ text: turn.text }]
          });
        }
      }
    }

    const userParts = [];
    if (message) {
      userParts.push({ text: message });
    }
    if (imageBase64 && mimeType) {
      const cleanBase64 = imageBase64.includes(",")
        ? imageBase64.split(",")[1]
        : imageBase64;
      userParts.push({
        inlineData: {
          data: cleanBase64,
          mimeType: mimeType
        }
      });
    }

    contents.push({ role: "user", parts: userParts });

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents,
      config: {
        systemInstruction: `${DOCTOR_SYSTEM_PROMPT}\n${modeInstruction}\n${langInstruction}`,
        temperature: 0.4
      }
    });

    res.json({
      reply: response.text || "I could not generate a response. Please try again."
    });
  } catch (err) {
    console.error("Kova Doctor API Error:", err);
    res.status(500).json({
      error: "Connection issue reaching Kova Doctor. Check your API key or try again."
    });
  }
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Kova Doctor running on port ${PORT}`);
});
