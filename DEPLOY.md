# Deploying the W2W members portal and backend

Server layout this guide assumes (from the existing setup):

- Backend: `/opt/w2w/members-backend` (branch `master`), runs as the `members-backend` systemd service, user `w2w`.
- Portal: `/opt/w2w/members-portal` (branch `main`), a static build served by nginx. No restart needed.
- nginx serves `api.wheel2wheel.racing` and proxies it to the backend on `127.0.0.1:3001`.
- The public site (`frontend`) is not part of this release.

Pick a quiet moment, not during a live race. The backend restart takes a few seconds, and open planner pages show "Reconnecting…" briefly.

---

## Step 0. On your own machine: commit and push

Push both repos (backend branch `master`, portal branch `main`). The server can only pull what is on GitHub.

## Step 1. On the server: back up the database

```bash
sudo -u postgres pg_dump <dbname> > ~/w2w-backup-$(date +%F).sql
```

## Step 2. Optional settings (skip if you don't need them)

Backend, `/opt/w2w/members-backend/.env`:

```
DISCORD_INVITE_URL=https://discord.gg/xxxxxxx
```

Shows an "Ask in Discord" button on the "waiting for approval" screen. Without it the button is hidden.

Portal, `/opt/w2w/members-portal/.env` (read when the portal is built, so set it before step 7):

```
VITE_PUBLIC_SITE_URL=https://wheel2wheel.racing
```

Shows the website link and the "Get in touch" panel on shared race results. Without it they are hidden.

## Step 3. Backend: pull and build

This also installs the new `compression` package.

```bash
sudo -u w2w bash -c 'cd /opt/w2w/members-backend && git pull && npm ci && npm run build'
```

## Step 4. Database changes (new columns and indexes)

Production does not update its own database structure, so do this one-time bootstrap. It creates every new column and index, and anything else from earlier releases that production is still missing.

```bash
cd /opt/w2w/members-backend
```

```bash
sudo -u w2w env NODE_ENV=development node dist/main.js
```

Wait for "Nest application successfully started", then press Ctrl+C.

### Alternative: run the SQL yourself

Use this instead of the bootstrap if you prefer to see exactly what changes. Every statement is safe to run twice. Run it as the database owner, for example `sudo -u postgres psql <dbname>`.

The new `event_guest_signups` table is the one place where the hand-written SQL could differ from what the app expects (for example the `uuid_generate_v4()` default needs the `uuid-ossp` extension that your other tables already use). If in doubt, use the bootstrap above, which creates it exactly as the app defines it.

```sql
ALTER TABLE events ADD COLUMN IF NOT EXISTS tyre_limit integer NULL;
ALTER TABLE events ADD COLUMN IF NOT EXISTS discord_message_id varchar NULL;
ALTER TABLE events ADD COLUMN IF NOT EXISTS discord_channel_id varchar NULL;
ALTER TABLE event_team_stints ADD COLUMN IF NOT EXISTS tyres_changed smallint NULL;
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS partial_tyre_change_seconds numeric(6,2) NULL;
ALTER TABLE team_highlights ADD COLUMN IF NOT EXISTS position integer NULL;
ALTER TABLE event_signups ADD COLUMN IF NOT EXISTS timeslot_preference uuid[] NULL;
ALTER TABLE events ADD COLUMN IF NOT EXISTS min_drivers_per_team integer NULL;
ALTER TABLE discord_bot_settings ADD COLUMN IF NOT EXISTS public_key varchar NULL;
ALTER TABLE discord_bot_settings ADD COLUMN IF NOT EXISTS alert_user_id varchar NULL;
ALTER TABLE driver_profiles ADD COLUMN IF NOT EXISTS discord_id varchar(20) NULL;
ALTER TABLE driver_profiles ADD COLUMN IF NOT EXISTS discord_username varchar(32) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_driver_profiles_discord_id ON driver_profiles (discord_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_driver_profiles_discord_username ON driver_profiles (discord_username);

CREATE TABLE IF NOT EXISTS event_guest_signups (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  driver_profile_id uuid NOT NULL REFERENCES driver_profiles(id) ON DELETE CASCADE,
  car_class varchar NULL,
  timeslot_ids uuid[] NOT NULL DEFAULT '{}',
  timeslot_preference uuid[] NULL,
  status varchar(20) NOT NULL DEFAULT 'CONFIRMED',
  signed_up_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_guest_signups_event_profile ON event_guest_signups (event_id, driver_profile_id);
CREATE INDEX IF NOT EXISTS idx_event_guest_signups_driver_profile_id ON event_guest_signups (driver_profile_id);

-- Auto-import of race results
ALTER TABLE iracing_teams
  ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS auto_import boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_checked_at timestamptz NULL;

CREATE TABLE IF NOT EXISTS iracing_auto_import_settings (
  id integer PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  mode varchar NOT NULL DEFAULT 'NOTIFY',
  delay_minutes integer NOT NULL DEFAULT 20,
  enabled_since timestamptz NULL,
  last_run_at timestamptz NULL,
  last_run_status varchar NULL,
  last_run_message text NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO iracing_auto_import_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS iracing_result_attempts (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  subsession_id integer NOT NULL,
  team_id integer NOT NULL,
  series_name varchar NULL,
  track_name varchar NULL,
  car_name varchar NULL,
  start_time timestamptz NULL,
  end_time timestamptz NULL,
  finishing_position_in_class integer NULL,
  finishing_position integer NULL,
  laps_complete integer NULL,
  status varchar NOT NULL DEFAULT 'FOUND',
  tries integer NOT NULL DEFAULT 0,
  last_error text NULL,
  race_result_id uuid NULL,
  announced_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_iracing_result_attempts_subsession_team UNIQUE (subsession_id, team_id)
);
CREATE INDEX IF NOT EXISTS idx_iracing_result_attempts_status ON iracing_result_attempts (status);

ALTER TABLE race_results
  ADD COLUMN IF NOT EXISTS import_source varchar(10) NULL,
  ADD COLUMN IF NOT EXISTS imported_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS event_id uuid NULL,
  ADD COLUMN IF NOT EXISTS event_team_id uuid NULL;
ALTER TABLE race_results
  ADD CONSTRAINT fk_race_results_event FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_race_results_event_team FOREIGN KEY (event_team_id) REFERENCES event_teams(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_race_results_event_id ON race_results (event_id);
CREATE INDEX IF NOT EXISTS idx_race_results_event_team_id ON race_results (event_team_id);

ALTER TABLE discord_bot_settings ADD COLUMN IF NOT EXISTS results_channel_id varchar NULL;

-- Public "Follow the race" link and OBS overlay (off for every team until an admin enables it)
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS follow_token varchar(64) NULL;
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS follow_names varchar(10) NOT NULL DEFAULT 'FULL';
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_teams_follow_token ON event_teams (follow_token) WHERE follow_token IS NOT NULL;

-- Personal race summary (opt-in Discord message after a result is imported)
ALTER TABLE driver_profiles ADD COLUMN IF NOT EXISTS race_summary_dm boolean NOT NULL DEFAULT false;

-- Team leads (per event crew) and the Discord thread per event team
CREATE TABLE IF NOT EXISTS event_team_leads (
  event_team_id uuid NOT NULL REFERENCES event_teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_team_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_event_team_leads_user_id ON event_team_leads (user_id);
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS discord_thread_id varchar NULL;
-- Discord channel per event (created from the event page inside a category)
ALTER TABLE events ADD COLUMN IF NOT EXISTS discord_event_channel_id varchar NULL;
ALTER TABLE discord_bot_settings ADD COLUMN IF NOT EXISTS event_category_id varchar NULL;

-- iRacing teams added by hand (teams we are not a member of / that no longer exist)
ALTER TABLE iracing_teams ADD COLUMN IF NOT EXISTS manual boolean NOT NULL DEFAULT false;

-- Fuel strategy: planned fuel saving and the final stint's safety margin
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS fuel_save_percent numeric(5,2) NULL;
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS finish_margin_laps numeric(4,1) NULL;
ALTER TABLE event_team_driver_settings ADD COLUMN IF NOT EXISTS fuel_save_percent numeric(5,2) NULL;

-- Weekly series events: the event type
ALTER TABLE events ADD COLUMN IF NOT EXISTS kind varchar(10) NOT NULL DEFAULT 'SPECIAL';

-- The original plan that "vs plan" is measured against
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS plan_baseline jsonb NULL;

-- Race mode (the plan page asks for confirmation before changes)
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS race_mode boolean NOT NULL DEFAULT false;

-- Private strategy link for the OBS overlay, and the plan the planner publishes for it
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS strategy_token varchar(64) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_teams_strategy_token ON event_teams (strategy_token) WHERE strategy_token IS NOT NULL;
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS published_plan jsonb NULL;

CREATE INDEX IF NOT EXISTS idx_race_result_laps_race_result_id ON race_result_laps (race_result_id);
CREATE INDEX IF NOT EXISTS idx_race_result_laps_driver_profile_id ON race_result_laps (driver_profile_id);
CREATE INDEX IF NOT EXISTS idx_race_result_driver_stints_race_result_id ON race_result_driver_stints (race_result_id);
CREATE INDEX IF NOT EXISTS idx_race_result_driver_stints_driver_profile_id ON race_result_driver_stints (driver_profile_id);
CREATE INDEX IF NOT EXISTS idx_race_results_car_id ON race_results (car_id);
CREATE INDEX IF NOT EXISTS idx_race_results_track_id ON race_results (track_id);
CREATE INDEX IF NOT EXISTS idx_race_results_start_time ON race_results (start_time);
CREATE INDEX IF NOT EXISTS idx_event_timeslots_event_id ON event_timeslots (event_id);
CREATE INDEX IF NOT EXISTS idx_event_teams_event_id ON event_teams (event_id);
CREATE INDEX IF NOT EXISTS idx_event_team_stints_event_team_id ON event_team_stints (event_team_id);
CREATE INDEX IF NOT EXISTS idx_event_team_stints_driver_user_id ON event_team_stints (driver_user_id);
CREATE INDEX IF NOT EXISTS idx_event_team_dummy_drivers_event_team_id ON event_team_dummy_drivers (event_team_id);
CREATE INDEX IF NOT EXISTS idx_event_signups_user_id ON event_signups (user_id);
CREATE INDEX IF NOT EXISTS idx_event_signups_event_team_id ON event_signups (event_team_id);
CREATE INDEX IF NOT EXISTS idx_achievement_awards_tier_id ON achievement_awards (tier_id);
CREATE INDEX IF NOT EXISTS idx_achievement_tiers_definition_id ON achievement_tiers (definition_id);
CREATE INDEX IF NOT EXISTS idx_liveries_car_id ON liveries (car_id);
CREATE INDEX IF NOT EXISTS idx_car_track_setups_track_id ON car_track_setups (track_id);
CREATE INDEX IF NOT EXISTS idx_events_starts_at ON events (starts_at);

-- Season raffle
CREATE TABLE IF NOT EXISTS raffle_cycles (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  name varchar NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS raffle_draws (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  cycle_id uuid NOT NULL REFERENCES raffle_cycles(id) ON DELETE CASCADE,
  name varchar NOT NULL,
  kind varchar(10) NOT NULL,
  cutoff_at timestamptz NOT NULL,
  prizes jsonb NOT NULL DEFAULT '[]',
  status varchar(10) NOT NULL DEFAULT 'PENDING',
  drawn_at timestamptz NULL,
  drawn_by_user_id varchar NULL,
  pool_snapshot jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS raffle_winners (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  draw_id uuid NOT NULL REFERENCES raffle_draws(id) ON DELETE CASCADE,
  place integer NOT NULL,
  driver_profile_id uuid NOT NULL,
  display_name varchar NOT NULL,
  prize varchar NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'UNCLAIMED',
  claim_deadline timestamptz NOT NULL,
  claimed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS raffle_adjustments (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  cycle_id uuid NOT NULL REFERENCES raffle_cycles(id) ON DELETE CASCADE,
  driver_profile_id uuid NOT NULL,
  delta integer NOT NULL,
  reason text NOT NULL,
  effective_at timestamptz NOT NULL,
  created_by_user_id varchar NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_raffle_draws_cycle_id ON raffle_draws (cycle_id);
CREATE INDEX IF NOT EXISTS idx_raffle_winners_draw_id ON raffle_winners (draw_id);
CREATE INDEX IF NOT EXISTS idx_raffle_adjustments_cycle_id ON raffle_adjustments (cycle_id);

-- Live telemetry from the W2W Overlays desktop app
ALTER TABLE event_teams ADD COLUMN IF NOT EXISTS telemetry_token varchar(64) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_teams_telemetry_token ON event_teams (telemetry_token) WHERE telemetry_token IS NOT NULL;
CREATE TABLE IF NOT EXISTS event_team_telemetry_laps (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  event_team_id uuid NOT NULL REFERENCES event_teams(id) ON DELETE CASCADE,
  subsession_id bigint NOT NULL,
  session_num integer NOT NULL,
  lap integer NOT NULL,
  car_idx integer NOT NULL DEFAULT -1,
  lap_time_seconds numeric(8,3) NULL,
  pit_lap boolean NOT NULL DEFAULT false,
  driver_cust_id integer NULL,
  driver_name varchar(100) NOT NULL DEFAULT '',
  fuel_at_line_liters numeric(7,2) NULL,
  fuel_source varchar(10) NULL,
  position integer NOT NULL DEFAULT 0,
  class_position integer NOT NULL DEFAULT 0,
  session_time_seconds numeric(10,3) NOT NULL DEFAULT 0,
  reporter_cust_id integer NULL,
  reporter_driving boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_event_team_telemetry_laps_lap UNIQUE (event_team_id, subsession_id, session_num, lap)
);
CREATE INDEX IF NOT EXISTS idx_event_team_telemetry_laps_event_team_id ON event_team_telemetry_laps (event_team_id);
CREATE TABLE IF NOT EXISTS event_team_telemetry_state (
  event_team_id uuid PRIMARY KEY REFERENCES event_teams(id) ON DELETE CASCADE,
  snapshot jsonb NOT NULL,
  reporter_cust_id integer NULL,
  reporter_driving boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now(),
  car_subsession_id bigint NULL,
  car_idx integer NULL,
  car_set_by_driver boolean NOT NULL DEFAULT false
);
-- When the race clock ran out and whether the race is over: after the finish the live data is ignored.
ALTER TABLE event_team_telemetry_state ADD COLUMN IF NOT EXISTS race_end jsonb NULL;
-- Owned content: what members own (from their iRacing account or ticked by hand), and the iRacing packages.
ALTER TABLE driver_profiles ADD COLUMN IF NOT EXISTS iracing_owned_content jsonb NULL;
ALTER TABLE driver_profiles ADD COLUMN IF NOT EXISTS manual_owned_content jsonb NULL;
ALTER TABLE iracing_cars ADD COLUMN IF NOT EXISTS package_id integer NULL;
ALTER TABLE iracing_cars ADD COLUMN IF NOT EXISTS free_with_subscription boolean NOT NULL DEFAULT false;
ALTER TABLE iracing_tracks ADD COLUMN IF NOT EXISTS package_id integer NULL;
ALTER TABLE iracing_tracks ADD COLUMN IF NOT EXISTS free_with_subscription boolean NOT NULL DEFAULT false;
ALTER TABLE event_team_telemetry_state ADD COLUMN IF NOT EXISTS stint_change jsonb NULL;
-- Pace by iRating (series page): clean-lap figures per driver and race, without names or ids.
CREATE TABLE IF NOT EXISTS iracing_pace_samples (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  season_id integer NOT NULL,
  race_week_num integer NOT NULL,
  subsession_id integer NOT NULL,
  car_id integer NOT NULL,
  car_name varchar NOT NULL,
  car_class varchar NOT NULL,
  irating_group integer NOT NULL,
  race_wet boolean NOT NULL,
  race_lap_ms integer NULL,
  race_laps integer NOT NULL DEFAULT 0,
  quali_wet boolean NOT NULL,
  quali_lap_ms integer NULL
);
CREATE INDEX IF NOT EXISTS idx_iracing_pace_samples_week ON iracing_pace_samples (season_id, race_week_num);
CREATE TABLE IF NOT EXISTS iracing_pace_scanned_subsessions (
  subsession_id integer PRIMARY KEY,
  season_id integer NOT NULL,
  scanned_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS iracing_pace_weeks (
  season_id integer NOT NULL,
  race_week_num integer NOT NULL,
  passes integer NOT NULL DEFAULT 0,
  done boolean NOT NULL DEFAULT false,
  PRIMARY KEY (season_id, race_week_num)
);
-- A driver can be on several teams of a weekly series event: placements move from event_signups.event_team_id
-- to a join table (existing placements are copied). The old column stays, unused, and can be dropped later.
CREATE TABLE IF NOT EXISTS event_signup_teams (
  signup_id uuid NOT NULL REFERENCES event_signups(id) ON DELETE CASCADE ON UPDATE CASCADE,
  event_team_id uuid NOT NULL REFERENCES event_teams(id) ON DELETE CASCADE ON UPDATE CASCADE,
  PRIMARY KEY (signup_id, event_team_id)
);
CREATE INDEX IF NOT EXISTS idx_event_signup_teams_signup ON event_signup_teams (signup_id);
CREATE INDEX IF NOT EXISTS idx_event_signup_teams_team ON event_signup_teams (event_team_id);
INSERT INTO event_signup_teams (signup_id, event_team_id) SELECT id, event_team_id FROM event_signups WHERE event_team_id IS NOT NULL ON CONFLICT DO NOTHING;
```

## Step 5. Restart the backend

```bash
sudo systemctl restart members-backend
```

Check that it started cleanly (no red errors):

```bash
sudo journalctl -u members-backend -n 60 --no-pager
```

## Step 6. nginx: let the live planner through

The live stint planner keeps a connection open and sends small updates through it. nginx must not hold those updates back, and the connection should be HTTP/2 so several open tabs don't use up the browser's connection limit.

1. Find the file for the API domain:

   ```bash
   sudo grep -ln "api.wheel2wheel.racing" /etc/nginx/sites-enabled/*
   ```

2. Open it (use the path printed above):

   ```bash
   sudo nano <path from the previous command>
   ```

3. In the first `server { ... }` block, directly **above** the existing `location / {`, add:

   ```nginx
       # Live stint planner: a long-lived stream that must not be buffered.
       location ~ ^/events/[^/]+/teams/[^/]+/stream$ {
           proxy_pass http://127.0.0.1:3001;
           proxy_http_version 1.1;
           proxy_set_header Connection '';
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_buffering off;
           proxy_cache off;
           gzip off;
           proxy_read_timeout 1h;
       }
   ```

4. In the same block, change

   ```nginx
       listen 443 ssl; # managed by Certbot
   ```

   to

   ```nginx
       listen 443 ssl http2; # managed by Certbot
   ```

   (Newer nginx versions may print a harmless warning about this line. It still works.)

5. Save in nano with Ctrl+O, Enter, Ctrl+X. Then test and reload:

   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```

   `nginx -t` checks the file first. If it reports an error, nothing is reloaded and the old config keeps running.

3b. In the same `server { ... }` block, right below the planner stream block, add one more rule for the public "Follow the race" live stream:

   ```nginx
       # Public "Follow the race" live stream: long-lived, must not be buffered.
       location ~ ^/public/follow/[^/]+/stream$ {
           proxy_pass http://127.0.0.1:3001;
           proxy_http_version 1.1;
           proxy_set_header Connection '';
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_buffering off;
           proxy_cache off;
           gzip off;
           proxy_read_timeout 1h;
       }
   ```

   Also make sure the general `location / { ... }` block contains `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` (yours already does).

   In `/opt/w2w/members-backend/.env` add `FOLLOW_TRUST_PROXY=true`. Without it, the public pages' rate limit counts every visitor as one person (the proxy's address), so a busy stream could lock out its own viewers.

Leave `client_max_body_size 10m;` and the Certbot lines as they are.

## Step 7. Members portal: pull and build

A static rebuild, no restart.

```bash
sudo -u w2w bash -c 'cd /opt/w2w/members-portal && git pull && npm ci && npm run build'
```

Anyone who already had the portal open will see "Couldn't load this page" the first time they open a new page. That is the portal noticing that its old files are gone. A reload fixes it.

Optional, in the nginx file that serves the portal's files: serve `index.html` with `Cache-Control: no-cache` so browsers always pick up new releases. The hashed files under `/assets/` can be cached for a long time.

## Step 8. Check that it worked

- Backend running:

  ```bash
  sudo systemctl status members-backend
  ```

- Compression is on (look for `content-encoding: gzip`):

  ```bash
  curl -sI -H 'Accept-Encoding: gzip' https://api.wheel2wheel.racing/stats/public-summary | grep -i content-encoding
  ```

- HTTP/2 is on (look for `HTTP/2 200`):

  ```bash
  curl -sI --http2 https://api.wheel2wheel.racing/stats/public-summary | head -1
  ```

- Live planner: open the same team plan in two browsers. Both should show a "Live" tag, and a stint change in one should appear in the other within a second. If the tag keeps saying "Reconnecting…", step 6 did not take effect.
- Click through the dashboard, an event page, a results page and the series page.
- Image uploads: the first car or track image upload creates its own upload folders. They must be writable by the `w2w` user, as the livery folder already is.

## Step 9. Turn on Discord signups (one time, after the deploy)

Members and guest drivers can sign up straight from the event post in Discord. This needs a one-time setup. Nothing in Discord changes until you do it.

1. Discord Developer Portal → your app → **General Information** → copy the **Public Key**.
2. In the members portal, open **Admin → Discord bot**. Paste the Public Key, enter your own Discord user ID (you get a direct message there when someone who is not linked tries to sign up), and save.
3. On the same page, copy the **Interactions endpoint URL** (it is `https://api.wheel2wheel.racing/discord/interactions`) and paste it into the Developer Portal under **General Information → Interactions Endpoint URL**, then save. Discord checks it immediately. If the check fails, the Public Key is usually wrong.
4. For the direct messages to reach you, you must share a server with the bot and allow direct messages from server members.
5. Check that `FRONTEND_URL` is set in `/opt/w2w/members-backend/.env` to the portal's address. The big **Sign up on the web app** button in the Discord post links to it.
6. Test with one new event: publish it, then click **Sign up in Discord** in the post (the small buttons under the web app sign-up). Only events published after this release get the buttons. Older posts are not tracked.

How people are recognised:

- **Members:** by their Discord account, the one they log in to the portal with. They must be approved members.
- **Guest drivers:** an admin enters the guest's **Discord username** (for example `delta2611`, no `@`) on the guest's driver form. The first time they sign up, the bot remembers their permanent Discord ID, so a later username change does not break the link.
- **Anyone else:** gets a private message to contact you, and you get a direct message with their `@username`.

## Step 10. Turn on automatic result import (one time, after the deploy)

Nothing happens until you switch it on. Start in notify-only mode.

1. Check that `FRONTEND_URL` is set in `/opt/w2w/members-backend/.env` to the portal's address. The Discord messages link to it.
2. In the portal, open **Admin → Settings → Discord bot** and enter the **Results channel ID**. Without it, no result messages are posted and the Auto-import tab shows a warning.
3. Open **Admin → Settings → Auto-import**:
   - In **Watched teams**, switch **Watch for results** on only for your own teams. Switch **Active** off for iRacing teams that are not yours, so they disappear from the team pickers.
   - Leave the mode on **Notify only** and switch **Auto-import race results** on. It only looks at results that finish after you switch it on.
   - Use **Run now** to test the check. A check also runs every 30 minutes.
4. After the first real race, new results appear in the **Results** panel as "Found" and are announced in the results channel. Click **Import** on them, or switch the mode to **Import automatically** once you trust it.

Things to know:

- It needs at least one admin with a working iRacing link (Edit profile → Link iRacing account). If none has one, the check is skipped and you get a direct message.
- A result is only picked up 20 minutes after the race has finished.
- When a result is linked to an event team, the event is marked **Completed** automatically once every team of that event that has a start time has a result. This also applies to results you import by hand.
- Turning auto-import off and on again resets "only results after you switch it on", so any gap in between is not backfilled.

## Step 11. Public "Follow the race" link and OBS overlay (optional)

Off for every team until you switch it on, per team.

1. Open a team's stint plan and click **Share live view**.
2. Switch on **Public live link**. You get two addresses to copy:
   - **Follow page** for friends and family: who is driving now, who is next, the clock and the stint list.
   - **OBS overlay** for a stream. In OBS: Sources → + → Browser, paste the address, width 1920, height 1080.
3. Choose how driver names are shown (full names, first names or initials).
4. Anyone with the address can see who drives when. Fuel, tyres, lap times and settings are never shown.
5. **Regenerate link** stops the old address immediately. Switching the link off does the same.
6. This needs the extra nginx rule from step 6 and `FOLLOW_TRUST_PROXY=true`. Without the nginx rule the live updates arrive late, and the pages fall back to checking every 15 seconds.

## Step 12. Team leads, Discord threads and the team recap (optional)

- **Team leads:** an admin picks them per event crew, on the crew's plan page under "Per-driver pace & fuel" → **Team lead** (only drivers placed on that crew can be chosen, up to 5). A lead can plan only that crew in that event (stints, planning settings, driver settings, guest drivers, availability, live link). Cars, start times, moving drivers, events and everything under Admin stay admin-only. A lead who is moved off the crew or cancels loses access immediately.
- **Discord thread per crew:** on a team's stint plan (admin), click **Discord thread** (one thread per crew, with a stint plan summary). The bot needs View Channel, Send Messages, Create Public Threads and Send Messages in Threads in the events channel. It uses the existing events channel, bot token and `FRONTEND_URL`.
- **Discord channel per event:** on the event page (admin), click **Discord channel** to create a new text channel for the whole event. First set Admin → Discord Bot → **Event category ID** (right-click the category in Discord → Copy Category ID). The bot additionally needs **Manage Channels** (on the server or on that category). The channel inherits the category permissions and starts with the event details.
- **Weekly series events:** when you create or edit an event, pick the type **Weekly series** (the default is **Special event**). When a weekly event is **published**, its own Discord channel is created automatically (in the **Event category**, set above) and the sign-up is posted in it and **pinned**. The bot needs **Manage Channels** (as above) and **Manage Messages** (to pin) there. Without an event category a weekly event gets no sign-up post (it never goes to the events channel); if the channel could not be made, unpublish and publish the event again after fixing it. Special events are unchanged: sign-up in the events channel, a channel on demand with the **Discord channel** button.
- **Team recap:** the **Recap** page (under Racing, after Results) needs nothing extra. It reads imported results and is cached for 5 minutes.
- **Season raffle:** members see their entries on the **Raffle** page (under Racing). An admin sets up a year under **Admin → Settings → Raffle → New raffle year**: pick the first and last day and the end of each season (S1 to S3 get a quarterly draw, S4 the yearly one; the prizes start as the ones on the poster and can be edited until a draw is run). Entries come from imported race results: a driver gets credit when they drove at least one lap in a result (a result linked to a weekly series event = 1, linked to a special event = 5, +2 for their first race with the team, +1 for every 5th weekly race in a row). **Every result a driver is in earns entries**, so a driver in two results of the same race (two iRacing teams, two cars) is credited for both; the first-race bonus is still once per driver, and a streak counts races, not results. A result with **no event** also counts, as a weekly race (1 entry, and part of the streak sequence); if another result of the same race is linked to an event, it takes that event's type. So a one-off race that should give 5 entries has to be linked to its special event, and a non-weekly result that stays unlinked will break the streak of everyone who did not drive it. Spotters and strategists have no record in the results: give them credit with **Add or remove entries** (it keeps your reason on the driver's list). A **quarterly draw only counts the entries earned in its own season** (since the previous draw's last day; S1 from the first day of the year), and the **yearly draw counts every entry of the year**. Run a draw with **Run draw** once its last day has passed (**Run early** before that; its last day then becomes today); each winner then has 14 days to claim, and **Draw again** picks a replacement from the same pool.

- **Live telemetry (W2W Overlays):** on a team's plan page (admin or the team's lead) click **Telemetry link**, switch **Receive live data** on, and paste the address and the token into the overlay app (**App → Team live data**, then **Send test**). The address is this backend's `/telemetry/ingest`, which must be reachable over https from the drivers' PCs (it is an ordinary short POST: the existing `location /` proxy covers it, no extra nginx block). While data arrives, the plan page shows a live panel (driver, lap, position, fuel with an "Estimated" badge when a teammate's app sends it, each stint against its plan, a low-fuel warning). Every member who may see the plan sees it; it is never on the public follow page or the overlay. Details to know:
  - The token is stored as it is and shown again for copying (like the follow links). **Make a new token** or switching it off stops the old one on its next request.
  - Teammates' overlay apps read the driver's latest status (for their fuel calculator) from `GET /telemetry/state` with the same token: no extra setup, the same proxy covers it. It answers only while the driver's own app is sending (nothing older than 60 s, nothing from a watcher), and a new token or switching the link off stops it like the ingest.
  - One token is one car. Data from another car of the same race is refused (403, the app shows "Token rejected"); if the driver's app reports a different car than a watcher's, the driver's car wins.
  - A lap sent twice is stored once; a copy from the driver replaces one from a teammate who was only watching. A single odd lap is skipped, never blocking the app's queue. Requests are limited to about 5 a second per token (in memory: one backend process).
  - **Live view** (on the plan page while data arrives): the same stints recalculated with each driver's measured lap time and fuel use for the same conditions (wet or dry, as the stint says), next to the plan. The plan itself does not change, and nothing adds or removes stints once the race has started. The follow page and the stream overlay show the live times. **Use live figures** (admin / lead) previews and then saves the measured figures to the drivers' settings.
  - **Stints are started by hand.** After a driver change or a refuelling stop the plan page asks whether to start the next stint; answering yes starts it at the moment that was noticed. Nothing is ever started, restarted or added by itself.
  - Laps are kept. **Pace from earlier races** appears on the plan page before a race when the same car has run the same track before: one click sets the team's lap time and fuel use (and each known driver's) from those laps. Wet and dry laps are not told apart.

## If something goes wrong

- Backend: `git checkout <previous commit>` in `/opt/w2w/members-backend`, then `npm ci`, `npm run build`, `sudo systemctl restart members-backend`.
- Portal: the same, with `npm ci` and `npm run build`.
- Database: every database change is an added column or index. The old code ignores them, so the database never needs to be rolled back. In the worst case, restore the backup from step 1.

## Things to know after this release

- Owned content: after the deploy, an admin runs "Sync from iRacing" once for both the car and the track catalog, so free content and packages are known. A member's owned cars and tracks are read when they link iRacing and on the weekly refresh. Members linked earlier get theirs at the next weekly refresh, or right away with "Re-sync now" on their profile. If iRacing stops sending it, the log shows "iRacing /member/info has no car_packages or track_packages".
- Events announced to Discord before this release are not tracked, so their signup list in the Discord post will not update. Only events published after the release are.
- A new race result can take up to 30 seconds to show in the dashboard stats (they are cached briefly).
- Weekly series events: an admin can put a signed-up driver on several teams (one per start time they can do), and the planner warns when two of their races overlap. The SQL above must run **before** the new backend starts: it moves the placements. Special events still allow one team per driver.
- The admin "import car usage since" button returns an error if a scan is already running. Try again after a minute.
- Pace by iRating (series page) covers the series with **Track most-used cars** switched on. After the deploy it reads their races from week 1 by itself, a portion every ten minutes (about a day for a season; the log shows "Pace catch-up: N race(s) stored"). It needs an admin with a linked iRacing account, like the car stats. A catalog sync carries the switch over to the new season; the season before is still filled in, and is found on the Series page under **Show archived seasons**.
- If the live connection cannot be established, the planner falls back to checking for changes every 15 seconds.
