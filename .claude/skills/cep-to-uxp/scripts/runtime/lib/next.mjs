import fs from "node:fs";
import path from "node:path";
import { interactiveChoice, modeAsk } from "./ask.mjs";
import { readMerged } from "./session.mjs";
import { dashboardBin, sessionBin, shellQuote } from "./paths.mjs";

const OPEN = new Set(["pending", "running", "waiting"]);

function answerOf(session, id) {
  const ask = session.asks.find((item) => item.id === id && item.status === "answered");
  return ask ? ask.answer : undefined;
}

/** A question with `when: { plan: "change" }` is asked only after that answer. */
export function whenMet(when, session) {
  if (!when) return true;
  return Object.entries(when).every(([id, wanted]) => {
    const got = answerOf(session, id);
    return Array.isArray(wanted) ? wanted.includes(got) : got === wanted;
  });
}

function fill(text, session, out) {
  const project = session.addon?.path || "";
  const check = `${session.steps.find((item) => item.id === "check")?.command || ""} --out ${shellQuote(out)}`.trim();
  return String(text || "").replaceAll("{out}", shellQuote(out)).replaceAll("{project}", project).replaceAll("{check}", check);
}

/**
 * The next command, from the session alone.
 * Order: mode, dashboard, pending question, unanswered question, then each step with its own command.
 * A step names its command in the extension. The session adds --out so the line works from any folder.
 */
export function nextAction(out, { dashboardUp = false } = {}) {
  const session = readMerged(out);
  if (!session) return { action: "start", say: "No session yet. Run start first." };
  const dashboard = session.mode === "dashboard" && dashboardUp;
  const sessionCmd = sessionBin();
  const dashCmd = dashboardBin();
  const outArg = `--out ${shellQuote(out)}`;

  if (session.steps.find((item) => item.id === "done")?.status === "done") {
    return { action: "finished", say: session.mode === "dashboard" ? `The session is finished. Run \`${dashCmd} stop ${outArg}\` if the dashboard is still up, then give the user your closing summary.` : "The session is finished. Give the user your closing summary." };
  }
  if (!session.mode) {
    const mode = modeAsk();
    const choices = mode.options.map((option) => `"${option.label}" (${option.id}: ${option.detail})`).join(" or ");
    return {
      action: "ask-mode",
      question: mode,
      command: `${sessionCmd} mode --set dashboard|chat ${outArg}`,
      say: `${interactiveChoice} Show the prompt "${mode.prompt}" and the options ${choices} in the tool. Then run \`${sessionCmd} mode --set <dashboard|chat> ${outArg}\`. If the user already chose chat or a local dashboard is unavailable in this environment, explain that and run \`${sessionCmd} mode --set chat ${outArg}\`.`
    };
  }
  const received = session.asks.find((ask) => ask.status === "answered" && ask.via === "dashboard" && !ask.deliveredAt);
  if (received) {
    const command = `${sessionCmd} wait --id ${received.id} ${outArg}`;
    return { action: "wait", ask: received.id, command, say: `Read the saved answer with \`${command}\`.` };
  }
  if (session.mode === "dashboard" && !dashboardUp) {
    return { action: "start-dashboard", command: `${dashCmd} start ${outArg}`, say: `The dashboard is not running. Run \`${dashCmd} start ${outArg}\`. Share the private dashboard link once after successful startup, then run \`${sessionCmd} next ${outArg}\`. Follow the startup result. A loopback permission error needs one approved retry before chat fallback.` };
  }

  const pending = session.asks.find((ask) => ask.status === "pending");
  if (pending) {
    return dashboard
      ? { action: "wait", ask: pending.id, command: `${sessionCmd} wait --id ${pending.id} --timeout 35 ${outArg}`, say: `The question "${pending.title || pending.id}" is on the dashboard. Do not write to the user. Run \`${sessionCmd} wait --id ${pending.id} --timeout 35 ${outArg}\` now, and again while status is pending.` }
      : { action: "ask-in-chat", ask: pending.id, command: `${sessionCmd} ask --id ${pending.id} ${outArg}`, say: `Read the saved question with \`${sessionCmd} ask --id ${pending.id} ${outArg}\` and follow its question instructions.` };
  }

  for (const question of readQuestions(out)) {
    if (question.id === "mode" || !whenMet(question.when, session)) continue;
    const asked = session.asks.find((item) => item.id === question.id);
    if (!asked) {
      return { action: "ask", ask: question.id, command: `${sessionCmd} ask --id ${question.id} ${outArg}`, say: dashboard
        ? `Publish \`${question.id}\` on the dashboard with \`${sessionCmd} ask --id ${question.id} ${outArg}\`, then wait. Do not ask it in chat. Do not answer it yourself, and wait for the user’s choice.`
        : `Run \`${sessionCmd} ask --id ${question.id} ${outArg}\`, then follow its question instructions.` };
    }
  }

  const readyForHostCheck = session.steps.some((step) => step.id === "compare" && step.status === "done") &&
    session.steps.some((step) => step.id === "check" && OPEN.has(step.status));
  const consent = answerOf(session, "adobe-automation");
  const adobeCmd = `${sessionCmd.replace(/ session$/, "")} adobe-check ${outArg}`;
  if (readyForHostCheck && !session.hostCheck && consent !== "manual") {
    if (consent === "automatic") {
      return {
        action: "run-adobe-check",
        say: `The user opted in. Tell them to return to this chat in ${session.hostAutomationAgent || "their agent app"} if a prompt needs their approval. Use existing access when available. Before each action that requires a separate approval, publish \`${adobeCmd} --progress waiting --task "<specific action and why>"\` in a separate command so the dashboard updates before the prompt. After approval, publish \`${adobeCmd} --progress running --task "<what you are checking>"\`. If approval was already granted, publish running directly. If a permission is denied or the automation tool fails, stop the automatic check and use \`${adobeCmd} --result blocked --evidence "<specific blocker>"\`. Use the absolute built manifest path to drive the picker through accessibility or keyboard controls when available. On macOS, use Command+Shift+G in the open file picker, enter the full manifest path, and confirm with the picker’s Open button. If screen capture fails, retry this way only if the agent can confirm the picker is focused and operate it independently of capture. Never send blind keystrokes. If the retry is unavailable or fails before loading, include the failed action and the built manifest path in the blocked evidence. Offer manual loading in UXP Developer Tools and continue browser review. After actual host testing use \`${adobeCmd} --result verified --evidence "<observed results>"\`. Never record browser-only results as Adobe verification.`
      };
    }
    return {
      action: "offer-adobe-check",
      command: adobeCmd,
      say: `Before launching an Adobe app or UXP Developer Tools, determine whether the current agent has native desktop automation. Run \`${adobeCmd} --capability available --agent "<actual agent app>"\` to ask for opt-in, or \`${adobeCmd} --capability unavailable\` if it lacks that capability. Wait for the user’s choice when asked.`
    };
  }

  // An answer that opens another round (a bug report) comes before any step: the agent works on it, then asks again.
  const again = session.asks.find((ask) => ask.status === "answered" && ask.options.find((option) => option.id === ask.answer)?.repeat);
  if (again) {
    const check = session.steps.find((item) => item.id === "check");
    const answeredAt = again.answeredAt ? Date.parse(again.answeredAt) : 0;
    const checkEnded = check?.endedAt ? Date.parse(check.endedAt) : 0;
    // After they fix and re-run check, do not reprint "read the screenshots". Say mark notes, then feedback.
    if (check?.status === "done" && answeredAt && checkEnded > answeredAt) {
      const nextFeedback = `${sessionCmd.replace(/ session$/, "")} feedback --changed "<one line: what you changed>" ${outArg}`;
      return {
        action: "fix-and-ask",
        ask: again.id,
        step: "try",
        command: nextFeedback,
        say: `The report is already read. Mark each fixed note (\`${sessionCmd} note --id <id> --status fixed ${outArg}\`), then run \`${nextFeedback}\`. Do not re-read the screenshots; do not ask the developer in chat.`
      };
    }
    const option = again.options.find((item) => item.id === again.answer);
    const words = again.answerText ? ` Their words: "${again.answerText}".` : "";
    const shots = (again.answerImages || []).map((file) => path.join(out, file));
    const seen = shots.length ? ` Screenshots to read: ${shots.join(", ")}.` : "";
    return { action: "apply", ask: again.id, say: `${option.then || "Work on what they sent, then ask again."}${words}${seen}` };
  }

  const ended = session.asks.find((ask) => ask.status === "answered" && ask.options.find((option) => option.id === ask.answer)?.ends);
  if (ended) {
    const summary = `Stopped by the user at the ${String(ended.title || ended.id).toLowerCase()} question. `;
    return { action: "stop", command: `${sessionCmd} done --stopped --summary "${summary}" ${outArg}`, say: `The user chose to stop. Run \`${sessionCmd} done --stopped --summary "${summary}" ${outArg}\` and tell them in one line.` };
  }

  const askBound = new Set(Object.values(session.askSteps || {}));
  const work = session.steps.find((item) => item.id !== "done" && item.id !== "prepare" && OPEN.has(item.status) && (item.command || item.say || !askBound.has(item.id)));
  if (work) {
    const command = work.command ? `${fill(work.command, session, out)} ${outArg}`.trim() : "";
    const say = work.id === "check" ? `Run \`${sessionCmd.replace(/ session$/, "")} check --evidence "<observed results and remaining gaps>" ${outArg}\`. Only use native automation after the user’s explicit opt-in.` : work.say ? fill(work.say, session, out) : `Work on the "${work.label}" step, then run \`${sessionCmd} next ${outArg}\`.`;
    return { action: work.id, step: work.id, ...(command ? { command } : {}), say: command && !say.includes(command) ? `${say} Command: \`${command}\`` : say };
  }
  const summary = "Describe what was built, where it is, and how to load it.";
  return { action: "finish", command: `${sessionCmd} done --summary "<${summary}>" ${outArg}`, say: `Everything is done. Run \`${sessionCmd} done --summary "<${summary}>" ${outArg}\`${session.mode === "dashboard" ? ", then stop the dashboard" : ""}, then give the user your closing summary.` };
}

export function reminder(out, options) {
  const next = nextAction(out, options);
  if (next.action === "finished") return "The session is finished.";
  return `Not finished. Next: ${next.say} Do not end your turn until \`${sessionBin()} next\` says finished.`;
}

function readQuestions(out) {
  try {
    return JSON.parse(fs.readFileSync(path.join(out, "questions.json"), "utf8"));
  } catch {
    return [];
  }
}
