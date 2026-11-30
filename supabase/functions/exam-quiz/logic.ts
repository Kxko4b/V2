// logic.ts — pure helpers for the exam quiz (no Deno / Supabase APIs, so plain Node can test them).

export type CoverQ = { kind: "cover"; payload: { front: string; back: string; explain?: string; points?: number; image_url?: string; image_alt?: string; image_caption?: string } };
export type MatchQ = { kind: "match"; payload: { pairs: Array<{ term: string; match: string; explain?: string }>; points?: number; image_url?: string; image_alt?: string; image_caption?: string } };
export type ChoiceQ = { kind: "choice"; payload: { question: string; options: string[]; answer: number; explain: string; points?: number; image_url?: string; image_alt?: string; image_caption?: string } };
// Fill in the blanks: text has one "___" per blank, answers has one entry per blank (alternatives separated by |).
export type GapQ = { kind: "gap"; payload: { text: string; answers: string[]; explain?: string; points?: number; image_url?: string; image_alt?: string; image_caption?: string } };
// Work it out yourself: accept (optional) lists plain spellings of the final answer for automatic checking.
export type SolveQ = { kind: "solve"; payload: { question: string; answer: string; steps?: string[]; accept?: string[]; explain?: string; points?: number; image_url?: string; image_alt?: string; image_caption?: string } };
export type Question = CoverQ | MatchQ | ChoiceQ | GapQ | SolveQ;

const clean = (value: unknown, max: number): string => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Pull the first JSON object out of a model answer (it may be wrapped in ``` fences or chatter). */
export function extractJson(text: string): any {
  const stripped = String(text ?? "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
  try { return JSON.parse(stripped); } catch { /* fall through */ }
  const first = stripped.indexOf("{");
  const last = stripped.lastIndexOf("}");
  if (first === -1 || last <= first) throw new Error("The AI did not return JSON.");
  try { return JSON.parse(stripped.slice(first, last + 1)); } catch { throw new Error("The AI returned malformed JSON."); }
}

/** Keep only well-formed questions. Anything odd is dropped, never repaired by guessing. */
export function validateQuestions(raw: any): Question[] {
  const out: Question[] = [];
  const seen = new Set<string>();
  const push = (q: Question, key: string) => { const k = key.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(q); } };

  const extras = (item: any) => {
    const points = Math.max(1, Math.min(5, Math.round(Number(item?.points) || 1)));
    const candidateUrl = String(item?.image_url ?? "").trim();
    const image_url = /^https:\/\//i.test(candidateUrl) && !candidateUrl.includes("...") ? candidateUrl.slice(0, 1000) : undefined;
    const image_alt = clean(item?.image_alt, 250) || undefined;
    const image_caption = clean(item?.image_caption, 250) || undefined;
    return { points, ...(image_url ? { image_url } : {}), ...(image_alt ? { image_alt } : {}), ...(image_caption ? { image_caption } : {}) };
  };

  for (const item of Array.isArray(raw?.cover) ? raw.cover : []) {
    const front = clean(item?.front, 300), back = clean(item?.back, 500);
    const explain = clean(item?.explain, 1000);
    if (front && back && front.toLowerCase() !== back.toLowerCase()) push({ kind: "cover", payload: { front, back, ...(explain ? { explain } : {}), ...extras(item) } }, "c:" + front);
  }

  for (const set of Array.isArray(raw?.match) ? raw.match : []) {
    const pairs = (Array.isArray(set?.pairs) ? set.pairs : Array.isArray(set) ? set : [])
      .map((p: any) => ({ term: clean(p?.term, 80), match: clean(p?.match, 120), explain: clean(p?.explain, 1000) }))
      .filter((p: any) => p.term && p.match);
    const terms = new Set(pairs.map((p: any) => p.term.toLowerCase()));
    const matches = new Set(pairs.map((p: any) => p.match.toLowerCase()));
    // a matching game needs every term and every answer to be unique, otherwise it has two right answers
    if (pairs.length >= 3 && pairs.length <= 6 && terms.size === pairs.length && matches.size === pairs.length) {
      push({ kind: "match", payload: { pairs, ...extras(set) } }, "m:" + pairs.map((p: any) => p.term).join("|"));
    }
  }

  for (const item of Array.isArray(raw?.choice) ? raw.choice : []) {
    const question = clean(item?.question, 400);
    const options = (Array.isArray(item?.options) ? item.options : []).map((o: unknown) => clean(o, 200)).filter(Boolean);
    const answer = Number(item?.answer);
    const distinct = new Set(options.map((o: string) => o.toLowerCase())).size === options.length;
    if (question && options.length >= 3 && options.length <= 5 && distinct && Number.isInteger(answer) && answer >= 0 && answer < options.length) {
      push({ kind: "choice", payload: { question, options, answer, explain: clean(item?.explain, 1000), ...extras(item) } }, "q:" + question);
    }
  }

  // Fill in the blanks: one answer per blank, 1 to 3 blanks.
  for (const item of Array.isArray(raw?.gap) ? raw.gap : []) {
    const text = clean(item?.text, 500);
    const answers = (Array.isArray(item?.answers) ? item.answers : []).map((a: unknown) => clean(a, 120)).filter(Boolean);
    const blanks = (text.match(/___/g) ?? []).length;
    if (text && blanks >= 1 && blanks <= 3 && answers.length === blanks) {
      push({ kind: "gap", payload: { text, answers, explain: clean(item?.explain, 1000), ...extras(item) } }, "g:" + text);
    }
  }

  // Solve it yourself: a task, the final answer, optional worked steps and optional auto-check spellings.
  for (const item of Array.isArray(raw?.solve) ? raw.solve : []) {
    const question = clean(item?.question, 500);
    const answer = clean(item?.answer, 200);
    const steps = (Array.isArray(item?.steps) ? item.steps : []).map((s: unknown) => clean(s, 300)).filter(Boolean).slice(0, 8);
    const accept = (Array.isArray(item?.accept) ? item.accept : []).map((a: unknown) => clean(a, 120)).filter(Boolean).slice(0, 6);
    if (question && answer) {
      push({ kind: "solve", payload: { question, answer, ...(steps.length ? { steps } : {}), ...(accept.length ? { accept } : {}), explain: clean(item?.explain, 1000), ...extras(item) } }, "s:" + question);
    }
  }
  return out;
}

const RULES = [
  "You write revision questions for a German school student (class 10, Realschule/Gesamtschule level).",
  "Use ONLY the topic notes the student gives you. Never add facts that are not in the notes.",
  "Follow the explicit language requested in the user prompt. Unless English or Spanish is the subject, questions and instructions should be in German.",
  "Return ONLY valid JSON in exactly the requested shape. Keep question wording concise, but make every explanation genuinely useful for learning.",
  "Every question may include points: an integer from 1 to 5 based on difficulty and answer depth. Simple recall is 1 point; multi-step or detailed explanations are 3–5 points.",
  "When a question genuinely benefits from a picture, you may include image_url with a direct publicly accessible HTTPS image URL you are confident exists, plus image_alt and image_caption. Do not invent URLs; omit image fields if unsure. Include at most one image in a set.",
  "MATH NOTATION: write every formula or equation between dollar signs, for example $x^2 + 3x - 4 = 0$. Inside the dollar signs use ^ for powers (x^2, x^(n+1)), _ for subscripts (a_1), sqrt(expr) for square roots, root(n, expr) for other roots, frac(top, bottom) for fractions, * for multiplication, and the symbols <=, >=, != , +- and pi. Never use LaTeX (no backslashes) and never put a formula outside dollar signs. Never use the dollar sign for money; write the currency word instead. Text without formulas needs no dollar signs.",
];

/** Small prompts instead of one big one: they run in parallel, so a slow model finishes sooner. */
export function buildPrompts(subject: string, topics: string, language = "German"): Array<{ part: "cover" | "match" | "choice" | "gap" | "solve"; system: string; user: string }> {
  const user = `Subject: ${subject}\nRequested question language: ${language}\n\nTopic notes:\n${topics.slice(0, 6000)}`;
  const shapes = {
    cover: ['{"cover":[{"front":"question or term","back":"answer","explain":"2-3 clear sentences explaining why this answer is correct and how to understand or remember it","points":1,"image_url":"https://...","image_alt":"...","image_caption":"..."}]}', "Give 10 cards. For every card, write a useful explanation of 2-3 sentences: explain why the answer is right, add the key reasoning or context, and give a short example or memory cue when useful. Do not merely repeat the answer."],
    match: ['{"match":[{"pairs":[{"term":"...","match":"...","explain":"1-2 sentences explaining why this term and meaning belong together"}],"points":2,"image_url":"https://...","image_alt":"...","image_caption":"..."}]}', "Give 2 sets of 5 pairs. Every term and every match must be unique. For each pair, add a clear 1-2 sentence explanation of the connection."],
    choice: ['{"choice":[{"question":"...","options":["...","...","...","..."],"answer":0,"explain":"2-4 clear sentences explaining why the correct option is correct and why the other options do not fit","points":1,"image_url":"https://...","image_alt":"...","image_caption":"..."}]}', "Give 8 questions with 4 options each. answer is the 0-based index of the correct option. Every explanation must be 2-4 meaningful sentences: name or clearly identify the correct answer, explain the underlying idea step by step in class-10-friendly language, and briefly distinguish the distractors where the notes support it. Include a concrete example or memory aid when useful. Never invent facts beyond the supplied notes and never just restate the correct option."],
    gap: ['{"gap":[{"text":"sentence with ___ for each blank","answers":["answer for blank 1"],"explain":"1-3 clear sentences explaining the answer","points":1}]}', "Give 6 fill-in-the-gap tasks. Write exactly three underscores ___ for every blank and use 1 to 3 blanks per task. answers has exactly one entry per blank, in order. Answers must be short (one to three words, or a short expression such as 2x or x^2 written plainly without dollar signs). Separate acceptable alternatives with | , for example Mitochondrium|Mitochondrien. Keep the task text in dollar notation where it contains formulas. The text must make the answer unambiguous."],
    solve: ['{"solve":[{"question":"task for the student to solve","accept":["2;3"],"answer":"final answer, formulas between dollar signs","steps":["step 1","step 2"],"explain":"1-3 sentences on the method","points":3}]}', "Give 5 tasks the student solves on their own with pen and paper, such as calculations, equations or applications. answer is the final result. steps is the worked solution as 2 to 6 short steps, one string each, with formulas between dollar signs. accept lists plain spellings of the final answer for automatic checking: write numbers plainly (2.5), and separate several solutions with a semicolon (2;3). Only include accept when the final answer is a number or a list of numbers; otherwise leave accept out and the student will check the answer themselves. Use only methods from the topic notes and double-check that your own answer is mathematically correct."],
  } as const;
  // Solve-it-yourself tasks only make sense for mathematical subjects or notes that contain formulas.
  const mathy = /mathe|math|algebra|geometr|physik|physics|chemi|rechn|gleichung|funktion|stochastik|trigonometr/i.test(subject) || /\^|√|sqrt\(|frac\(/.test(topics);
  const parts = (Object.keys(shapes) as Array<keyof typeof shapes>).filter((part) => part !== "solve" || mathy);
  return parts.map((part) => ({
    part, user, system: [...RULES, "Shape: " + shapes[part][0], shapes[part][1]].join("\n"),
  }));
}
