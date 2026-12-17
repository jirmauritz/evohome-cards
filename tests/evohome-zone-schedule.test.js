import { afterEach, describe, expect, it, vi } from "vitest";

import "../evohome-cards.js";

const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const week = days.map((day, i) => ({
  day_of_week: day,
  switchpoints: [
    { time_of_day: "06:00", heat_setpoint: 21 },
    { time_of_day: "22:00", heat_setpoint: 15 + i / 2 },
  ],
}));

function createRoom(room = "living_room", { compact = true, enableSchedule = true } = {}) {
  const entity = `climate.${room}`;
  const scheduleEntity = `${entity}_tcc`;
  const card = document.createElement("evohome-zone-card");
  card.setConfig({ entity, compact, ...(enableSchedule && { schedule_entity: scheduleEntity }) });
  document.body.append(card);
  const target = { entity_id: scheduleEntity };
  const hass = {
    states: {
      [entity]: { state: "heat", attributes: { current_temperature: 20, temperature: 21 } },
      [scheduleEntity]: { state: "heat", attributes: { min_temp: 8, max_temp: 28 } },
    },
    callService: vi.fn().mockResolvedValue({ response: { [scheduleEntity]: { schedule: week } } }),
  };
  card.hass = hass;
  const get = (id) => card.shadowRoot.getElementById(id);
  const click = (id) => get(id).click();
  const set = (id, value, event = "input") => {
    const input = get(id);
    input.value = value;
    input.dispatchEvent(new Event(event, { bubbles: true }));
  };
  const day = (i) => set("schedule-day", String(i), "change");
  return { card, entity, hass, target, get, click, set, day };
}

describe("weekly zone schedules", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("only requests schedules on expanded, configured rooms and renders a proportional colored day", async () => {
    const room = createRoom();
    const legacy = createRoom("legacy_room", { compact: false, enableSchedule: false });
    expect(legacy.get("weekly-schedule")).toBeNull();
    expect(legacy.hass.callService).not.toHaveBeenCalled();
    expect(room.get("weekly-schedule")).toBeNull();
    expect(room.hass.callService).not.toHaveBeenCalled();

    room.click("compact-expand");
    expect(room.hass.callService).toHaveBeenCalledWith(
      "evohome_tcc", "get_schedule", {}, room.target, false, true,
    );
    await Promise.resolve();
    room.day(0);
    const panel = room.get("weekly-schedule");
    const segments = [...panel.querySelectorAll(".schedule-segment")];
    expect(segments.map((segment) => segment.style.flexGrow)).toEqual(["360", "960", "120"]);
    expect(new Set(segments.map((segment) => segment.style.background)).size).toBe(3);
    expect(segments.map((segment) => segment.textContent)).toEqual(["18°C", "21°C", "15°C"]);
    expect(segments.map((segment) => segment.getAttribute("aria-label"))).toEqual([
      "00:00–06:00: 18°C (carryover)", "06:00–22:00: 21°C", "22:00–24:00: 15°C",
    ]);
    expect(panel.querySelector(".schedule-labels")).toBeNull();
    expect(panel.querySelector(".schedule-axis").textContent).toBe("00:0012:0024:00");

    room.card.shadowRoot.querySelector(".header").click();
    expect(room.get("weekly-schedule")).toBeNull();
    room.click("compact-expand");
    expect(room.hass.callService).toHaveBeenCalledTimes(2);
  });

  it("saves a sorted full week to one room and preserves per-day edits across live updates", async () => {
    const room = createRoom();
    const other = createRoom("bedroom");
    room.click("compact-expand");
    other.click("compact-expand");
    await Promise.resolve();
    room.day(0);
    room.click("schedule-edit");
    room.set("schedule-temp-0", "22.5");
    room.click("schedule-add");
    room.set("schedule-time-2", "01:40");
    room.set("schedule-temp-2", "19");
    room.day(1);
    expect(room.get("schedule-temp-0").value).toBe("21");
    room.click("schedule-remove-1");
    expect(room.get("schedule-remove-0").disabled).toBe(true);

    room.card.hass = {
      ...room.hass,
      states: { ...room.hass.states, [room.entity]: { ...room.hass.states[room.entity] } },
    };
    room.day(0);
    expect(room.get("schedule-temp-0").value).toBe("22.5");
    room.click("schedule-save");
    expect(room.hass.callService).toHaveBeenLastCalledWith("evohome_tcc", "set_schedule", {
      schedule: [
        {
          day_of_week: "Monday",
          switchpoints: [
            { time_of_day: "01:40", heat_setpoint: 19 },
            { time_of_day: "06:00", heat_setpoint: 22.5 },
            week[0].switchpoints[1],
          ],
        },
        { day_of_week: "Tuesday", switchpoints: [week[1].switchpoints[0]] },
        ...week.slice(2),
      ],
    }, room.target, false);
    await Promise.resolve();
    expect(room.get("weekly-schedule").textContent).toContain("Schedule saved.");
    expect(room.get("schedule-segment-2").getAttribute("aria-label")).toBe("06:00–22:00: 22.5°C");
    other.day(0);
    expect(other.get("schedule-segment-1").getAttribute("aria-label")).toBe("06:00–22:00: 21°C");
    expect(other.hass.callService).toHaveBeenCalledTimes(1);
  });

  it("limits each day to six changes and rejects invalid drafts without writing", async () => {
    const room = createRoom("living_room", { compact: false });
    await Promise.resolve();
    room.day(0);
    room.click("schedule-edit");
    for (let i = 2; i < 6; i++) room.click("schedule-add");
    expect(room.get("schedule-add").disabled).toBe(true);
    expect(room.get("weekly-schedule").querySelectorAll(".schedule-edit-row")).toHaveLength(6);
    for (let i = 5; i >= 2; i--) room.click(`schedule-remove-${i}`);

    const alert = () => room.get("weekly-schedule").querySelector('[role="alert"]').textContent;
    room.set("schedule-time-1", "06:00");
    room.click("schedule-save");
    expect(alert()).toContain("used more than once");
    room.set("schedule-time-1", "06:05");
    room.click("schedule-save");
    expect(alert()).toContain("10-minute increments");
    room.set("schedule-time-1", "06:10");
    room.set("schedule-temp-1", "30");
    room.click("schedule-save");
    expect(alert()).toContain("temperatures from 8 to 28");
    expect(room.hass.callService).toHaveBeenCalledTimes(1);
    room.click("schedule-discard");
    expect(room.get("schedule-segment-2").textContent).toBe("15°C");
  });

  it("allows creation only after a confirmed missing schedule and retains a failed save", async () => {
    const room = createRoom();
    room.hass.callService.mockRejectedValueOnce(new Error("Service unavailable"));
    room.click("compact-expand");
    await Promise.resolve();
    expect(room.get("weekly-schedule").textContent).toContain("Service unavailable");
    expect(room.get("schedule-edit")).toBeNull();

    room.hass.callService.mockRejectedValueOnce({
      translation_domain: "evohome_tcc",
      translation_key: "no_schedule",
    });
    room.click("schedule-retry");
    await Promise.resolve();
    expect(room.get("schedule-edit").textContent).toBe("Create schedule");
    room.click("schedule-edit");
    for (let i = 0; i < days.length; i++) {
      room.day(i);
      room.set("schedule-temp-0", "17");
    }

    room.hass.callService.mockRejectedValueOnce(new Error("Controller unreachable"));
    room.click("schedule-save");
    await Promise.resolve();
    expect(room.get("weekly-schedule").textContent).toContain("Controller unreachable");
    expect(room.get("schedule-temp-0").value).toBe("17");
    room.click("schedule-save");
    await Promise.resolve();
    expect(room.get("schedule-segment-0").getAttribute("aria-label")).toBe("00:00–24:00: 17°C");
  });

  it("preselects all other days and copies independent drafts only to checked days", async () => {
    const room = createRoom("living_room", { compact: false });
    await Promise.resolve();
    room.day(0);
    room.click("schedule-edit");
    room.set("schedule-temp-1", "24");
    room.click("schedule-copy");
    const choices = [...room.get("schedule-copy-options").querySelectorAll('input[type="checkbox"]')];
    expect(choices.map((choice) => choice.dataset.copyDay)).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(choices.every((choice) => choice.checked)).toBe(true);
    for (const choice of choices) choice.click();
    expect(room.get("schedule-copy-apply").disabled).toBe(true);
    choices[0].click();
    choices[5].click();
    room.click("schedule-copy-apply");
    expect(room.get("schedule-copy-options").hidden).toBe(true);
    expect(room.hass.callService).toHaveBeenCalledTimes(1);

    room.day(1);
    expect(room.get("schedule-temp-1").value).toBe("24");
    room.set("schedule-temp-1", "25");
    room.day(6);
    expect(room.get("schedule-temp-1").value).toBe("24");
    room.day(0);
    expect(room.get("schedule-temp-1").value).toBe("24");
    room.day(2);
    expect(room.get("schedule-temp-1").value).toBe("16");
    room.click("schedule-save");
    const [, action, { schedule }] = room.hass.callService.mock.lastCall;
    expect(action).toBe("set_schedule");
    expect(schedule.map((day) => day.switchpoints[1].heat_setpoint)).toEqual([24, 25, 16, 16.5, 17, 17.5, 24]);
  });

  it("does not render a response for a room that is no longer configured", async () => {
    const room = createRoom();
    let finishRead;
    room.hass.callService.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
    room.click("compact-expand");

    const newTarget = "climate.bedroom_tcc";
    room.card.setConfig({ entity: "climate.bedroom", schedule_entity: newTarget });
    room.hass.callService.mockResolvedValueOnce({ response: { [newTarget]: { schedule: [] } } });
    room.card.hass = {
      ...room.hass,
      states: { "climate.bedroom": room.hass.states[room.entity] },
    };
    await Promise.resolve();
    finishRead({ response: { [room.target.entity_id]: { schedule: week } } });
    await Promise.resolve();

    expect(room.get("weekly-schedule").textContent).toContain("did not return a full week");
    expect(room.get("schedule-edit")).toBeNull();
    expect(room.get("weekly-schedule").querySelector(".schedule-track")).toBeNull();
  });
});
