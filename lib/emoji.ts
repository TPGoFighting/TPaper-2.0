export const EMOJI = /[#*0-9]\uFE0F?\u20E3|[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D\u20E3\u{E0020}-\u{E007F}]/gu;

export function withoutEmoji(text: string): string {
  return text.replace(EMOJI, '');
}
