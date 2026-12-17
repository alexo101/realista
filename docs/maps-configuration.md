# Google Maps keys

- Set `GOOGLE_MAPS_BROWSER_KEY` to a separate, website/referrer-restricted key for Maps JavaScript, Places, and Maps Embed. The browser receives only this key from `/api/maps-config`.
- Keep `GOOGLE_MAPS_API_KEY` server-side for geocoding; restrict it to the server and the Geocoding API where possible. Do not reuse it as the browser key. Rotate it if it was previously exposed.
- If the browser key is absent or matches the server key, `/api/maps-config` returns 503. No server key is substituted: browser maps and Maps-dependent address validation are unavailable, and the address preview is omitted. Server geocoding still uses its own key.
- The client no longer reads `VITE_GOOGLE_MAPS_API_KEY`.
