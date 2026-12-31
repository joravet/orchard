/**
 * Apple's descriptions and bios contain light HTML (<br>, <i>), and anyone can
 * write a playlist description. Only these bare tags get through: never their
 * attributes (one could run code), and every other < or > is shown as text.
 */
const KEEP = new Set(["br", "i", "b", "em", "strong"]);
const MAX_CHARS = 20_000;

export function lightHtml(text: string): string {
  return text.slice(0, MAX_CHARS).replace(/<(\/?)([a-z][a-z0-9-]*)[^>]*>|<[!?/][^>]*>|[<>]/gi, (all, close?: string, name?: string) => {
    if (all === "<") return "&lt;";
    if (all === ">") return "&gt;";
    const tag = name?.toLowerCase();
    return tag && KEEP.has(tag) ? `<${close}${tag}>` : "";
  });
}
