(function (global) {
  "use strict";

  const DAYS = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];

  const MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function toDate(input) {
    const date =
      input instanceof Date
        ? input
        : input && typeof input.getTime === "function"
          ? new Date(input.getTime())
          : input == null
            ? new Date()
            : new Date(input);
    if (Number.isNaN(date.getTime())) {
      throw new RangeError("Invalid date");
    }
    return date;
  }

  function greetingPrefix(hours) {
    if (hours < 12) return "Good morning";
    if (hours < 18) return "Good afternoon";
    return "Good evening";
  }

  function format(date, name, hour12) {
    const d = toDate(date);
    const hours = d.getHours();
    const minutes = pad2(d.getMinutes());
    const use12 = Boolean(hour12);

    const time = use12
      ? `${hours % 12 || 12}:${minutes}`
      : `${pad2(hours)}:${minutes}`;
    const period = use12 ? (hours >= 12 ? "PM" : "AM") : "";
    const formattedDate = `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;

    const cleanName = typeof name === "string" ? name.trim() : "";
    const baseGreeting = greetingPrefix(hours);
    const greeting = cleanName ? `${baseGreeting}, ${cleanName}` : baseGreeting;

    return {
      time,
      period,
      date: formattedDate,
      greeting,
    };
  }

  const HomeTime = { format };

  if (global) {
    global.HomeTime = HomeTime;
  }
  if (typeof module === "object" && module !== null && module.exports) {
    module.exports = HomeTime;
  }
})(typeof window !== "undefined" ? window : globalThis);
