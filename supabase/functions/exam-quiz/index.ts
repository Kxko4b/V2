// exam-quiz: turns the topic notes of one exam into quiz questions with the AI and stores them.
// Slow AI models used to outlast the phone's patience ("Load failed"), so this answers at once, keeps working in the
// background and reports progress through exams.quiz_state ('working' -> 'done' | 'error'). The admin page polls that.
// Row-level security decides who may read/write, so anyone who is not the owner simply sees "exam not found".
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildPrompts, extractJson, validateQuestions } from "./logic.ts";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type ModelOptions = { model?: string; fallbackModel?: string; maxTokens?: number; timeoutMs?: number };

async function askModel(apiKey: string, p: { system: string; user: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> }, options: ModelOptions = {}): Promise<any> {
  // Use a known fast free endpoint first and a dynamic free-model router as fallback.
  // The previous hard-coded Nemotron fallback was removed from OpenRouter's free tier.
  const models = [...new Set([options.model ?? "openrouter/free", options.fallbackModel ?? "nvidia/nemotron-3.5-lightning:free"])];
  let lastError = "";
  for (let attempt = 0; attempt < models.length; attempt++) {
    const model = models[attempt];
    const startedAt = Date.now();
    try {
      const response = await fetch(OPENROUTER_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-Title": "Kxko Exam Quiz" },
        body: JSON.stringify({ model, messages: [{ role: "system", content: p.system }, { role: "user", content: p.user }], temperature: 0.2, max_tokens: options.maxTokens ?? 3000, stream: false }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 60000),
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 500).replace(/\s+/g, " ").trim();
        throw new Error(`AI service answered HTTP ${response.status} for ${model}${detail ? `: ${detail}` : ""}`);
      }
      const data = await response.json();
      const message = data?.choices?.[0]?.message;
      let content = message?.content ?? data?.output_text ?? data?.text ?? data?.choices?.[0]?.text;
      if (Array.isArray(content)) content = content.map((c: any) => (typeof c === "string" ? c : c?.text ?? c?.content ?? "")).join("");
      if (typeof content !== "string" || !content.trim()) {
        const blocks = Array.isArray(data?.output) ? data.output.flatMap((item: any) => Array.isArray(item?.content) ? item.content : []) : [];
        content = blocks.map((block: any) => block?.text ?? "").filter(Boolean).join("\\n");
      }
      if (typeof content !== "string" || !content.trim()) {
        const finish = String(data?.choices?.[0]?.finish_reason ?? "unknown");
        const reason = String(message?.refusal ?? data?.error?.message ?? "").slice(0, 180);
        throw new Error("AI returned an empty answer (finish reason: " + finish + ")" + (reason ? ": " + reason : "") + ".");
      }
      const result = extractJson(content);
      console.info(`EXAM QUIZ AI: model=${model}, elapsed_ms=${Date.now() - startedAt}, output_chars=${content.length}`);
      return result;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      console.warn(`EXAM QUIZ AI: model=${model} failed after ${Date.now() - startedAt}ms: ${lastError}`);
    }
  }
  throw new Error(lastError);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (req.method !== "POST") return json({ success: false, error: "Only POST is supported." }, 405);
    const auth = req.headers.get("authorization") ?? "";
    if (!/^Bearer\s+\S+/i.test(auth)) return json({ success: false, error: "Sign in first." }, 401);
    const apiKey = Deno.env.get("OPENROUTER_API_KEY");
    if (!apiKey) throw new Error("Missing OPENROUTER_API_KEY secret.");
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });

    const body = await req.json().catch(() => ({}));
    const examId = String(body?.exam_id ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(examId)) return json({ success: false, error: "exam_id is missing." }, 400);

    const { data: exam, error: examError } = await supabase.from("exams").select("id, subject, topics, quiz_state, quiz_started_at").eq("id", examId).maybeSingle();
    if (examError) throw new Error("Could not load the exam: " + examError.message);
    if (!exam) return json({ success: false, error: "Exam not found." }, 404);
    if (body?.action === "study_guide") {
      if (!String(exam.topics ?? "").trim()) return json({ success: false, error: "Add topic notes to this exam first." }, 400);
      const language = String(body?.language ?? "German").slice(0, 100);
      const guide = await askModel(apiKey, {
        system: [
          "You are a clear, encouraging tutor preparing a class 10 student for a school quiz.",
          "Create a short study guide using ONLY the supplied topic notes. Do not invent facts.",
          "Use the requested language. For Spanish subject revision, explain concepts in German while preserving Spanish vocabulary and examples.",
          "Make it visualisable: describe key shapes, layouts, sequences, or real-world scenes in words when relevant, so the student can imagine them before picture-based questions.",
          "Return ONLY JSON with an intro string and a sections array containing heading and text strings.",
          "Use 3 to 5 sections, accessible language, and no quiz questions."
        ].join("\n"),
        user: JSON.stringify({ subject: exam.subject, language, topic_notes: String(exam.topics).slice(0, 6000) }),
      });
      return json({ success: true, guide });
    }

    if (body?.action === "grade_image") {
      const imageData = String(body?.image_data ?? "");
      if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(imageData) || imageData.length > 5_000_000) {
        return json({ success: false, error: "The whiteboard image is missing, invalid, or too large. Clear the board and try again." }, 400);
      }
      const question = String(body?.question ?? "").slice(0, 1200);
      const reference = String(body?.reference ?? "").slice(0, 2500);
      const answer = String(body?.answer ?? "").slice(0, 500);
      const subject = String(body?.subject ?? exam.subject ?? "").slice(0, 100);
      if (!question || !reference) return json({ success: false, error: "The question or reference solution is missing." }, 400);
      let checked;
      try {
        checked = await askModel(apiKey, {
        system: [
          "You are a careful, encouraging maths and science teacher checking a student's handwritten working for a school test.",
          "Read the attached whiteboard image. It contains the student's own working. Also consider the student's typed final answer if supplied.",
          "Be brief: return only the requested JSON, with concise feedback and one short next hint.",
          "Compare the method and result with the reference solution. Award partial credit for correct steps even if the final answer is wrong.",
          "If an error appears, identify the first incorrect line or step visible in the image, explain exactly what is wrong there, and show the corrected next step before giving any final-answer hint.",
          "Do not assume unreadable writing. If a symbol or step is unclear, say exactly what you could not read and ask the student to rewrite that part.",
          "For parabola questions, check the algebra and mathematical reasoning, including expanding brackets, solving equations, roots, vertex and intercepts.",
          "Never invent steps that are not visible. Keep feedback specific, concise, and suitable for a class 10 student.",
          "Return ONLY JSON with points (0 to 1), correct (boolean), feedback (string), and next_hint (string).",
          "points must be between 0 and 1 in increments of 0.25. correct is true only when the method and result are substantially correct."
        ].join("\n"),
        user: [
          { type: "text", text: JSON.stringify({ subject, question, typed_final_answer: answer, reference_solution: reference }) },
          { type: "image_url", image_url: { url: imageData } }
        ]
      }, { model: "nvidia/nemotron-3.5-super-vl:free", fallbackModel: "openrouter/free", maxTokens: 4096, timeoutMs: 60000 });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error("EXAM QUIZ IMAGE GRADING FAILED:", detail);
        return json({ success: false, error: "The AI checker could not finish reading the image. Please try again." }, 503);
      }
      const rawPoints = Number(checked?.points);
      const points = Number.isFinite(rawPoints) ? Math.max(0, Math.min(1, Math.round(rawPoints * 4) / 4)) : 0;
      const feedback = String(checked?.feedback ?? "I could not read enough of the working to mark it reliably.").slice(0, 700);
      const next_hint = String(checked?.next_hint ?? "").slice(0, 400);
      const correct = typeof checked?.correct === "boolean" ? checked.correct : points >= 0.75;
      return json({ success: true, result: { points, correct, feedback, next_hint } });
    }

    if (body?.action === "grade") {
      const answers = Array.isArray(body?.answers) ? body.answers.slice(0, 20) : [];
      if (!answers.length) return json({ success: false, error: "No written answers were supplied." }, 400);
      const safeAnswers = answers.map((item: any, index: number) => ({
        id: String(item?.id ?? index).slice(0, 80),
        question: String(item?.question ?? "").slice(0, 1200),
        answer: String(item?.answer ?? "").slice(0, 2500),
        reference: String(item?.reference ?? "").slice(0, 2500),
        kind: String(item?.kind ?? "written").slice(0, 20),
      }));
      if (safeAnswers.some((a: any) => !a.question || !a.reference)) {
        return json({ success: false, error: "A question or reference answer is missing." }, 400);
      }
      const marked = await askModel(apiKey, {
        system: [
          "You are a fair examiner grading a student's short written answers for a German school test.",
          "Use the reference answer as a marking guide, not as a demand for identical wording. Accept accurate paraphrases and equivalent terminology.",
          "Award partial credit for partly correct answers. Award 0 for blank or irrelevant answers. Do not reward confident but factually wrong statements.",
          "Only use information supported by the question and reference answer. If the reference is incomplete or ambiguous, grade conservatively and explain the limitation.",
          "Return ONLY valid JSON in this exact shape: {\"results\":[{\"id\":\"same id\",\"points\":0.0,\"feedback\":\"brief explanation\"}]}.",
          "points must be a number from 0 to 1 in increments of 0.25. Include exactly one result for each supplied id. Keep feedback concise and in the language of the question."
        ].join("\n"),
        user: JSON.stringify({ subject: exam.subject, answers: safeAnswers }),
      }, { model: "nvidia/nemotron-3.5-lightning:free", fallbackModel: "openrouter/free", maxTokens: 2500, timeoutMs: 45000 });
      const incoming = Array.isArray(marked?.results) ? marked.results : [];
      const byId = new Map<string, any>();
      for (const result of incoming) {
        const id = String(result?.id ?? "");
        if (!safeAnswers.some((a: any) => a.id === id)) continue;
        const rawPoints = Number(result?.points);
        const points = Number.isFinite(rawPoints) ? Math.max(0, Math.min(1, Math.round(rawPoints * 4) / 4)) : 0;
        byId.set(id, { id, points, feedback: String(result?.feedback ?? "No feedback returned.").slice(0, 500) });
      }
      const results = safeAnswers.map((a: any) => byId.get(a.id) ?? {
        id: a.id, points: 0, feedback: "The AI did not return a mark for this answer."
      });
      return json({ success: true, results });
    }

    if (!String(exam.topics ?? "").trim()) return json({ success: false, error: "Add topic notes to this exam first. The AI only quizzes what is written there." }, 400);
    const busyFor = exam.quiz_started_at ? Date.now() - Date.parse(exam.quiz_started_at) : Infinity;
    if (exam.quiz_state === "working" && busyFor < 3 * 60 * 1000) return json({ success: true, started: false, message: "Already working on it." });

    const mark = (state: string, message = "") => supabase.from("exams").update({ quiz_state: state, quiz_message: message }).eq("id", examId);
    const start = await supabase.from("exams").update({ quiz_state: "working", quiz_message: "", quiz_started_at: new Date().toISOString() }).eq("id", examId);
    if (start.error) throw new Error("Could not start: " + start.error.message);

    const work = (async () => {
      try {
        const parts = await Promise.allSettled(buildPrompts(exam.subject, exam.topics, String(body?.language ?? "German").slice(0, 100)).map((p) => askModel(apiKey, p)));
        const merged: any = {};
        const failed: string[] = [];
        parts.forEach((r, i) => {
          if (r.status === "fulfilled") Object.assign(merged, r.value);
          else failed.push(r.reason?.message ?? "failed");
        });
        const questions = validateQuestions(merged);
        if (questions.length === 0) throw new Error(failed[0] ? `The AI did not answer (${failed[0]}). Try again in a minute.` : "The AI answer had no usable questions. Add more detail to the topic notes and try again.");
        if (body?.replace === true) await supabase.from("exam_questions").delete().eq("exam_id", examId);
        const insert = await supabase.from("exam_questions").insert(questions.map((q) => ({ exam_id: examId, kind: q.kind, payload: q.payload })));
        if (insert.error) throw new Error("Could not save the questions: " + insert.error.message);
        await mark("done", `${questions.length} questions added.` + (failed.length ? ` (${failed.length} of ${parts.length} parts failed, run it again for more.)` : ""));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error("EXAM QUIZ ERROR:", message);
        await mark("error", message.slice(0, 300));
      }
    })();
    // @ts-ignore EdgeRuntime exists in the Supabase edge runtime
    EdgeRuntime.waitUntil(work);
    return json({ success: true, started: true }, 202);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("EXAM QUIZ ERROR:", message);
    return json({ success: false, error: message }, 500);
  }
});
