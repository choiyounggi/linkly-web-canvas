// Dates and times of the 기록 tab, in the browser's time zone.

/** "12월 22일" */
export const dayText = (at: number): string => {
  const date = new Date(at);
  return `${date.getMonth() + 1}월 ${date.getDate()}일`;
};

/** "09:05" */
export const timeText = (at: number): string => {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
};

/** The same calendar day, the year included. */
export const sameDay = (a: number, b: number): boolean =>
  new Date(a).toDateString() === new Date(b).toDateString();
