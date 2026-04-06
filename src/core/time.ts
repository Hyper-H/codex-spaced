function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

export function localCalendarDate(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
