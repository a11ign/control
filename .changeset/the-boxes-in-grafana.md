---
"@a11ign/control": patch
---

The fleet's boxes are shown in Grafana (A11-1061): each box's state, jobs running and waiting, captures and capture time by reader, boxes idle while jobs wait, and one log line for every box error. A user timer on the agents host sends them (`ansible/fleet-figures-schedule.yml`, installed by a person), and the dashboard is `grafana/the-boxes.json`.
