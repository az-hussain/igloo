/** Forecasts from Open-Meteo (free, no key). It only ever gets a city. */

const HOURS = 13; // now to twelve hours out
const LIKELY = 40; // percent; below this it isn't worth mentioning

const SKY = [[0, "Clear"], [1, "Mostly clear"], [2, "Partly cloudy"], [3, "Cloudy"], [48, "Foggy"], [57, "Drizzle"], [67, "Rain"], [77, "Snow"], [82, "Showers"], [86, "Snow showers"], [99, "Thunderstorms"]];

async function get(url, params) {
  const res = await fetch(`${url}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`the forecast service answered ${res.status}`);
  return res.json();
}

const hourName = (h) => `${((h + 11) % 12) + 1}${h < 12 ? "am" : "pm"}`;

/** The one thing worth knowing about the hours ahead. */
export function headline(hours, wind, windUnit) {
  const wet = hours.map((h) => h.chance >= LIKELY);
  const from = wet.indexOf(true);
  if (from >= 0) {
    const what = hours[from].snow ? "Snow" : "Rain";
    const dry = wet.indexOf(false, from);
    const until = dry < 0 ? "" : hourName(hours[dry].hour);
    const again = dry < 0 ? -1 : wet.indexOf(true, dry);
    const back = again < 0 ? "" : `, back at ${hourName(hours[again].hour)}`;
    if (!from) return until ? `${what} until ${until}${back}` : `${what} for the next 12 hours`;
    const start = `${what} from ${hourName(hours[from].hour)}`;
    return !until ? start : back ? `${start} to ${until}${back}` : `${start}, dry by ${until}`;
  }
  if (wind >= (windUnit === "mph" ? 20 : 32)) return `Dry, but windy: ${wind} ${windUnit}`;
  return "Dry for the next 12 hours";
}

/** Open-Meteo's answer as what the screen draws. */
export function tidyForecast(place, f, fahrenheit) {
  const { time, temperature_2m: temp, precipitation_probability: chance, precipitation, snowfall } = f.hourly;
  // Rain is reported for the hour before each time, so the hour starting at i is in i + 1
  const hours = time.slice(0, HOURS).map((t, i) => ({
    hour: Math.floor((t + f.utc_offset_seconds) / 3600) % 24,
    temp: Math.round(temp[i]),
    chance: precipitation[i + 1] > 0 ? chance[i + 1] ?? 0 : 0,
    snow: snowfall[i + 1] > 0,
  }));
  const wind = Math.round(f.current.wind_speed_10m);
  return {
    title: place, hours,
    now: Math.round(f.current.temperature_2m),
    feels: Math.round(f.current.apparent_temperature),
    high: Math.round(f.daily.temperature_2m_max[0]),
    low: Math.round(f.daily.temperature_2m_min[0]),
    sky: SKY.find(([code]) => f.current.weather_code <= code)?.[1] ?? "",
    headline: headline(hours, wind, fahrenheit ? "mph" : "km/h"),
  };
}

/** @param place "New York" or "Portland, Maine" */
export async function forecast(place) {
  const [name, ...where] = String(place ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!name) throw new Error("place is required: a city, like New York");
  const { results = [] } = await get("https://geocoding-api.open-meteo.com/v1/search", { name, count: 20, format: "json" });
  const fits = (r) => where.every((w) => [r.admin1, r.country, r.country_code].some((x) => x?.toLowerCase() === w.toLowerCase()));
  const city = results.find(fits);
  if (!city) throw new Error(`can't find "${place}"; give a city, with its full state or country name if need be`);
  const fahrenheit = city.country_code === "US";
  const f = await get("https://api.open-meteo.com/v1/forecast", {
    latitude: city.latitude, longitude: city.longitude, timezone: "auto", timeformat: "unixtime",
    forecast_days: 2, forecast_hours: HOURS + 1,
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
    hourly: "temperature_2m,precipitation_probability,precipitation,snowfall",
    daily: "temperature_2m_max,temperature_2m_min",
    ...(fahrenheit ? { temperature_unit: "fahrenheit", wind_speed_unit: "mph" } : {}),
  });
  return tidyForecast(city.name, f, fahrenheit);
}
