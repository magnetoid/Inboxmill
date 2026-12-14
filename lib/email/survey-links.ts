// How a survey block says where its answers lead, until each person's email gets links of its own. Server only: it uses Buffer.

/** The link of one answer of a survey block. Filled in by lib/email/tracking.ts. */
export const surveyTag = (block: string, answer: number) => `{{survey.${Buffer.from(block).toString("base64url")}.${answer}}}`;
/** Puts the links in their place. */
export const fillSurveyLinks = (html: string, link: (block: string, answer: string) => string) => html.replace(/\{\{survey\.([\w-]+)\.(\d{1,2})\}\}/g, (_, block: string, answer: string) => link(Buffer.from(block, "base64url").toString("utf8"), answer));
