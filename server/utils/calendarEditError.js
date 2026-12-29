// A problem worth showing to the person at the display, with an HTTP status.
class CalendarEditError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = CalendarEditError;
