// When unsaved work was kept, as text. A file of its own, so that the start view (modes/start-panel.ts) does not bring all of drafts.ts with it
/** "14:32", with the day when it was another one */
export function draftTime(at: number, now: Date = new Date()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (d.toDateString() === now.toDateString()) return time;
  const year = d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' as const };
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...year })}, ${time}`;
}
