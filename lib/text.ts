/** Plain words somebody else wrote: no control characters, and nothing that would become a personal field in an email. */
export const plainWords = (s: unknown, most: number, lines = false): string =>
  String(s ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(lines ? /[\u0000-\u0009\u000b-\u001f\u007f‪-‮⁦-⁩]/g : /[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, " ")
    .replace(/\{(?=\{)/g, "{ ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, most);
