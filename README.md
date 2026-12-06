# Street Alert

An AI-powered, community-driven platform for reporting and monitoring road obstructions using GPS locations and photo uploads.

## Technologies

React, TypeScript, Vite, Supabase, Leaflet, Google Gemini API.

## Key Features

- GPS-based road obstruction reporting.
- Photo uploads for visual documentation.
- Google Gemini AI image analysis to identify obstructions and assess severity.
- Interactive map with real-time report updates.
- Community voting to verify reported obstructions.
- Automatic report resolution based on community votes.

## How It Works

1. Users submit road obstruction reports with photographs and GPS locations.
2. Gemini analyses uploaded photographs and classifies potential obstructions.
3. Reports appear on the interactive map.
4. Community members vote on whether an obstruction is still present.
5. Reports are automatically marked as resolved when the voting threshold is reached.

## Architecture

React and TypeScript frontend deployed on Vercel, connected to Supabase for database, authentication, storage and real-time updates. A Supabase Edge Function securely communicates with Google Gemini for image analysis.

## Known Limitations

- Voting is not location-verified.
- Anonymous authentication may allow multiple identities.
- AI classification may be inaccurate.
- The three-vote resolution threshold needs real-world validation.

## Links

- Live Demo: https://street-alert.vercel.app
- GitHub: https://github.com/harenijai24/street-alert
