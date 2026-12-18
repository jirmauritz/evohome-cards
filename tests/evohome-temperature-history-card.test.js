import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../evohome-cards.js";

const livingRoom = "climate.living_room";
const kitchen = "climate.kitchen";
const bedroom = "climate.bedroom";
const now = "2026-12-18T10:00:00.000Z";
const start = "2026-12-17T10:00:00.000Z";

function record(time, current_temperature, mode = "heat") {
  return { lu: Date.parse(time) / 1000, s: mode, a: { current_temperature, temperature: 35 } };
}

function createCard(callWS, entities = [livingRoom, kitchen, bedroom]) {
  const card = document.createElement("evohome-temperature-history-card");
  card.setConfig({ entities });
  card.hass = {
    callWS,
    config: { time_zone: "UTC", unit_system: { temperature: "\u00B0C" } },
    states: {
      [livingRoom]: { attributes: { friendly_name: "Living Room" } },
      [kitchen]: { attributes: { friendly_name: "Kitchen" } },
      [bedroom]: { attributes: { friendly_name: "Bedroom" } },
    },
  };
  document.body.append(card);
  return card;
}

describe("evohome-temperature-history-card", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("requests one 24-hour history window and plots measured temperatures from attribute-only updates", async () => {
    const callWS = vi.fn().mockResolvedValue({
      [livingRoom]: [
        record("2026-12-17T09:00:00Z", 20),
        record("2026-12-17T22:00:00Z", 21),
      ],
      [kitchen]: [record(start, 19)],
      [bedroom]: [record(start, null)],
    });
    const { shadowRoot } = createCard(callWS, [livingRoom, kitchen, bedroom, kitchen]);
    await Promise.resolve();

    expect(callWS).toHaveBeenCalledExactlyOnceWith({
      type: "history/history_during_period",
      start_time: start,
      end_time: now,
      entity_ids: [livingRoom, kitchen, bedroom],
      include_start_time_state: true,
      significant_changes_only: false,
      minimal_response: false,
      no_attributes: false,
    });
    const [livingLine, kitchenLine] = shadowRoot.querySelectorAll("svg .series");
    expect(shadowRoot.querySelectorAll("svg")).toHaveLength(1);
    expect(shadowRoot.querySelectorAll(".series")).toHaveLength(2);
    expect(livingLine.getAttribute("stroke")).not.toBe(kitchenLine.getAttribute("stroke"));
    expect(livingLine.getAttribute("d")).toMatch(/^M44\.00,[\d.]+ H228\.00 V[\d.]+ H412\.00$/);
    expect(kitchenLine.getAttribute("d")).toMatch(/^M44\.00,[\d.]+ H412\.00$/);
    expect(shadowRoot.querySelector("svg").textContent).not.toContain("35");
    const labels = [...shadowRoot.querySelectorAll("li")].map(li => li.textContent);
    expect(labels).toEqual(["Living Room", "Kitchen", "Bedroom (no data)"]);
  });

  it("leaves a gap while a room is unavailable and restarts the line when data returns", async () => {
    const callWS = vi.fn().mockResolvedValue({
      [livingRoom]: [
        record(start, 20),
        record("2026-12-17T16:00:00Z", 20, "unavailable"),
        record("2026-12-17T22:00:00Z", 21),
      ],
    });
    const { shadowRoot } = createCard(callWS, [livingRoom]);
    await Promise.resolve();

    expect(shadowRoot.querySelector(".series").getAttribute("d"))
      .toMatch(/^M44\.00,[\d.]+ H136\.00 M228\.00,[\d.]+ H412\.00$/);
  });

  it("plots numeric sensor states alongside climate attributes, using a common unit", async () => {
    const diningRoom = "sensor.jidelna_jidelna_temperature";
    const callWS = vi.fn().mockResolvedValue({
      [livingRoom]: [record(start, 20)],
      [diningRoom]: [
        { lu: Date.parse(start) / 1000, s: "68", a: { unit_of_measurement: "\u00B0F" } },
        { lu: Date.parse("2026-12-17T16:00:00Z") / 1000, s: "unavailable" },
        { last_updated: "2026-12-17T22:00:00Z", state: "21", attributes: { unit_of_measurement: "\u00B0C" } },
      ],
    });
    const { shadowRoot } = createCard(callWS, [livingRoom, diningRoom]);
    await Promise.resolve();

    expect(callWS.mock.lastCall[0].entity_ids).toEqual([livingRoom, diningRoom]);
    const [climateLine, sensorLine] = [...shadowRoot.querySelectorAll(".series")].map(line => line.getAttribute("d"));
    const [firstPoint] = climateLine.split(" ");
    expect(firstPoint).toBe("M44.00,126.50"); // 20°C and 68°F plot at the same height.
    expect(sensorLine).toBe(`${firstPoint} H136.00 M228.00,51.50 H412.00`);
  });

  it("refreshes the rolling window and stops requesting after removal", async () => {
    const callWS = vi.fn().mockResolvedValue({});
    const card = createCard(callWS);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(callWS).toHaveBeenCalledTimes(2);
    expect(callWS.mock.lastCall[0]).toMatchObject({
      start_time: "2026-12-17T10:05:00.000Z",
      end_time: "2026-12-18T10:05:00.000Z",
    });
    expect(card.shadowRoot.querySelector("[role=status]").textContent).toContain("No room temperatures recorded");

    card.remove();
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(callWS).toHaveBeenCalledTimes(2);
  });

  it("reports history request failures and preserves the previous chart", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const callWS = vi.fn()
      .mockResolvedValueOnce({ [livingRoom]: [record(start, 20)] })
      .mockRejectedValueOnce(new Error("History unavailable"));
    const card = createCard(callWS);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(card.shadowRoot.querySelector("[role=status]").textContent).toContain("Could not refresh");
    expect(card.shadowRoot.querySelectorAll(".series")).toHaveLength(1);
  });
});
