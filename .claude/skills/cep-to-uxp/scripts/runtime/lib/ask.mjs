/** The first question is always mode. A skill adds the rest through its extension. */

export function modeAsk() {
  return {
    id: "mode",
    title: "How to follow this session",
    prompt: "How do you want to follow this session? The dashboard opens on this computer. Chat keeps the questions in the conversation.",
    options: [
      { id: "dashboard", label: "Live dashboard (Recommended)", detail: "Opens a loopback page. Progress and decisions are there." },
      { id: "chat", label: "Stay in chat", detail: "No page opens." }
    ]
  };
}

export function planAll(extra = []) {
  return [modeAsk(), ...extra.filter((item) => item && item.id !== "mode")];
}

export const interactiveChoice = "Call AskQuestion or the current agent’s equivalent interactive choice tool. In Codex, use request_user_input when available or request_user_input_async otherwise. Use a plain chat question only if no interactive choice tool is available. Wait for the user’s reply before recording a choice.";
