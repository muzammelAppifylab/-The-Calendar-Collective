/** "3 people are waiting for a time": the notice on the Overview and on Bookings (counted to 100). */
export const waitingTitle = (n: number) => (n >= 100 ? '100 or more people are waiting for a time' : n === 1 ? '1 person is waiting for a time' : `${n} people are waiting for a time`);
export const WAITING_TEXT = 'They are on a waiting list. A time that opens is offered to them by email, or you can give them one.';
