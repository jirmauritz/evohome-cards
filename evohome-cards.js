/**
 * Evohome Zone Card v10
 * A custom Lovelace card for Honeywell Evohome zones.
 *
 * Config options:
 *   entity:           (required) climate entity
 *   name:             (optional) display name override
 *   clear_override_entity: (optional) button entity to clear zone overrides
 *   show_hvac_toggle: (optional) default true
 *   show_accent_bar:  (optional) default true
 *   temp_pills:       (optional) default false - tinted background pills on temps
 *   compact:          (optional) default false - minimal status-only view
 *   schedule_entity:  (optional) Evohome TCC climate entity for this same zone
 */
const EVOHOME_SCHEDULE_DAYS = [
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
];
const EVOHOME_MAX_SWITCHPOINTS = 6;
const EVOHOME_SCHEDULE_TIME = /^(?:[01]\d|2[0-3]):[0-5]0$/;

class EvohomeZoneCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = {};
    this._hass = null;
    this._localTemp = null;
    this._durationMins = 60;
    this._showCustomDuration = false;
    this._dirty = false;
    this._loading = false;
    this._expectedMode = null;
    this._loadingTimeout = null;
    this._countdownInterval = null;
    this._expanded = false;
  }

  static getStubConfig() {
    return { entity: "climate.living_room" };
  }

  setConfig(config) {
    if (!config.entity) {
      throw new Error("You must define an entity (climate.xxx)");
    }
    if (config.schedule_entity != null &&
        (typeof config.schedule_entity !== "string" || !/^climate\.[a-z0-9_]+$/.test(config.schedule_entity))) {
      throw new Error("schedule_entity must be an Evohome TCC climate entity (climate.xxx)");
    }
    this._config = {
      entity: config.entity,
      name: config.name || null,
      clear_override_entity:
        config.clear_override_entity || "button.reset_" + config.entity.split(".")[1],
      show_hvac_toggle: config.show_hvac_toggle !== false,
      show_accent_bar: config.show_accent_bar !== false,
      temp_pills: config.temp_pills === true,
      compact: config.compact === true,
      schedule_entity: config.schedule_entity || null,
    };
    this._schedule = {
      day: null, saved: null, draft: null, busy: null, error: "",
      attempted: false, missing: false, notice: "", copyDays: null,
    };
    this._localTemp = null;
    this._durationMins = 60;
    this._showCustomDuration = false;
    this._dirty = false;
    this._loading = false;
    this._expectedMode = null;
    this._expanded = false;
    this._render();
  }

  set hass(hass) {
    var oldHass = this._hass;
    this._hass = hass;

    if (!oldHass || !this._config.entity) {
      this._render();
      return;
    }

    var oldState = oldHass.states[this._config.entity];
    var newState = hass.states[this._config.entity];
    var scheduleEntity = this._config.schedule_entity;
    var scheduleChanged = scheduleEntity && oldHass.states[scheduleEntity] !== hass.states[scheduleEntity];

    if (oldState !== newState) {
      if (!this._dirty) {
        this._localTemp = null;
      }

      if (this._loading) {
        var shouldClear = false;
        if (!newState || !this._expectedMode) {
          shouldClear = true;
        } else {
          var attrs = newState.attributes || {};
          var status = attrs.status || {};
          var setpointStatus = status.setpoint_status || {};
          var currentMode = setpointStatus.setpoint_mode || "FollowSchedule";
          if (currentMode === this._expectedMode) {
            shouldClear = true;
          }
        }
        if (shouldClear) {
          this._loading = false;
          this._expectedMode = null;
          if (this._loadingTimeout) {
            clearTimeout(this._loadingTimeout);
            this._loadingTimeout = null;
          }
        }
      }
    }
    if (oldState !== newState || scheduleChanged) this._render();
  }

  _tempColor(temp) {
    if (temp === null || temp === undefined) return "#9c9c9c";
    if (temp >= 25) return "#fc0000";
    if (temp >= 22) return "#fc6c28";
    if (temp >= 19) return "#fc9828";
    if (temp >= 16) return "#7cbc58";
    if (temp > 5) return "#6ca4fc";
    return "#9c9c9c";
  }

  _tempColorRgb(temp) {
    if (temp === null || temp === undefined) return "156,156,156";
    if (temp >= 25) return "252,0,0";
    if (temp >= 22) return "252,108,40";
    if (temp >= 19) return "252,152,40";
    if (temp >= 16) return "124,188,88";
    if (temp > 5) return "108,164,252";
    return "156,156,156";
  }

  _pillStyle(temp) {
    if (!this._config.temp_pills) return "";
    var rgb = this._tempColorRgb(temp);
    var color = this._tempColor(temp);
    return "background:rgba(" + rgb + ",0.12); color:" + color + "; padding:4px 10px; border-radius:12px; display:inline-block;";
  }

  _compactPillStyle(temp) {
    if (!this._config.temp_pills) return "";
    var rgb = this._tempColorRgb(temp);
    var color = this._tempColor(temp);
    return "background:rgba(" + rgb + ",0.12); color:" + color + "; padding:2px 8px; border-radius:10px; display:inline-block;";
  }

  _escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  _getEntity() {
    if (!this._hass || !this._config.entity) return null;
    return this._hass.states[this._config.entity];
  }

  _getStatus(entity) {
    var attrs = entity.attributes;
    var status = attrs.status || {};
    var setpoints = status.setpoints || {};
    var setpointStatus = status.setpoint_status || {};
    var tempStatus = status.temperature_status || {};
    var faults = status.activeFaults || [];
    var companion = this._hass.states[this._config.schedule_entity];
    var companionAttrs = companion?.state !== "unavailable" && companion?.state !== "unknown"
      ? companion?.attributes : null;
    var thisSwitchpoint = companionAttrs?.this_switchpoint;
    var nextSwitchpoint = companionAttrs?.next_switchpoint;

    return {
      friendlyName: this._config.name || attrs.friendly_name || "Zone",
      currentTemp: attrs.current_temperature,
      targetTemp: attrs.temperature,
      presetMode: attrs.preset_mode,
      hvacMode: entity.state,
      minTemp: attrs.min_temp || 5,
      maxTemp: attrs.max_temp || 35,
      thisSpTemp: thisSwitchpoint?.temperature ?? setpoints.this_sp_temp,
      nextSpFrom: nextSwitchpoint?.from ?? setpoints.next_sp_from,
      nextSpTemp: nextSwitchpoint?.temperature ?? setpoints.next_sp_temp,
      setpointMode: setpointStatus.setpoint_mode || "FollowSchedule",
      targetHeatTemp: setpointStatus.target_heat_temperature,
      overrideUntil: setpointStatus.until || null,
      sensorTemp: tempStatus.temperature,
      sensorAvailable: tempStatus.is_available !== false,
      activeFaults: faults,
    };
  }

  _isOverride(status) {
    return (
      status.setpointMode === "TemporaryOverride" ||
      status.setpointMode === "PermanentOverride"
    );
  }

  _formatTime(isoString) {
    if (!isoString) return "\u2014";
    var d = new Date(isoString);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  _formatDate(isoString) {
    if (!isoString) return "";
    var d = new Date(isoString);
    var now = new Date();
    var tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (d.toDateString() === now.toDateString()) return "today";
    if (d.toDateString() === tomorrow.toDateString()) return "tomorrow";
    return d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  }

  _timeRemaining(untilIso) {
    if (!untilIso) return null;
    var now = new Date();
    var until = new Date(untilIso);
    var diffMs = until - now;
    if (diffMs <= 0) return "expired";
    var hours = Math.floor(diffMs / 3600000);
    var mins = Math.floor((diffMs % 3600000) / 60000);
    if (hours > 0) return hours + "h " + mins + "m remaining";
    return mins + "m remaining";
  }

  _durationToEndTime(mins) {
    var d = new Date();
    d.setMinutes(d.getMinutes() + mins);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  _buildHoursOptions() {
    var selected = Math.floor(this._durationMins / 60);
    var html = "";
    for (var i = 0; i <= 23; i++) {
      var sel = i === selected ? " selected" : "";
      html += "<option value='" + i + "'" + sel + ">" + i + "</option>";
    }
    return html;
  }

  _buildMinsOptions() {
    var selected = this._durationMins % 60;
    var html = "";
    for (var i = 0; i <= 55; i += 5) {
      var selAttr = i === selected ? " selected" : "";
      var label = String(i).padStart(2, "0");
      html += "<option value='" + i + "'" + selAttr + ">" + label + "</option>";
    }
    return html;
  }

  _getEffectiveTarget(status) {
    if (this._isOverride(status)) {
      return status.targetHeatTemp ?? status.targetTemp;
    }
    // The native integration's schedule cache can lag behind its live target.
    return status.targetTemp ?? status.targetHeatTemp ?? status.thisSpTemp;
  }

  _handleTempChange(delta) {
    var entity = this._getEntity();
    if (!entity) return;
    var status = this._getStatus(entity);
    var current = this._localTemp !== null ? this._localTemp : this._getEffectiveTarget(status);
    var newTemp = Math.min(status.maxTemp, Math.max(status.minTemp, current + delta));
    this._localTemp = Math.round(newTemp * 2) / 2;
    this._dirty = true;
    this._render();
  }

  _setDuration(mins) {
    this._durationMins = mins;
    this._showCustomDuration = false;
    this._dirty = true;
    this._render();
  }

  _toggleCustomDuration() {
    this._showCustomDuration = !this._showCustomDuration;
    this._render();
  }

  _handleCustomHours(val) {
    var hours = parseInt(val, 10) || 0;
    var currentMins = this._durationMins % 60;
    this._durationMins = Math.min(1439, (hours * 60) + currentMins);
    if (this._durationMins < 1) this._durationMins = 1;
    this._dirty = true;
    this._render();
  }

  _handleCustomMins(val) {
    var mins = parseInt(val, 10) || 0;
    var currentHours = Math.floor(this._durationMins / 60);
    this._durationMins = Math.min(1439, (currentHours * 60) + mins);
    if (this._durationMins < 1) this._durationMins = 1;
    this._dirty = true;
    this._render();
  }

  _startLoading(expectedMode) {
    var self = this;
    this._loading = true;
    this._expectedMode = expectedMode || null;

    if (this._loadingTimeout) clearTimeout(this._loadingTimeout);
    this._loadingTimeout = setTimeout(function () {
      self._loading = false;
      self._expectedMode = null;
      self._loadingTimeout = null;
      self._render();
    }, 30000);

    this._render();
  }

  _stopLoading() {
    this._loading = false;
    this._expectedMode = null;
    if (this._loadingTimeout) {
      clearTimeout(this._loadingTimeout);
      this._loadingTimeout = null;
    }
    this._render();
  }

  _applyOverride() {
    var entity = this._getEntity();
    if (!entity || !this._hass) return;
    var status = this._getStatus(entity);

    var temp = this._localTemp !== null ? this._localTemp : this._getEffectiveTarget(status);
    var totalMins = Math.min(1439, Math.max(1, this._durationMins));
    var draftTemp = this._localTemp;
    var draftDirty = this._dirty;

    this._localTemp = null;
    this._dirty = false;
    this._startLoading("TemporaryOverride");

    this._hass
      .callService("evohome", "set_zone_override", {
        entity_id: this._config.entity,
        setpoint: temp,
        duration: {
          hours: Math.floor(totalMins / 60),
          minutes: totalMins % 60,
        },
      })
      .catch(function (err) {
        console.error("Evohome override failed:", err);
        this._localTemp = draftTemp;
        this._dirty = draftDirty;
        this._stopLoading();
      }.bind(this));
  }

  _applyPermanentOverride() {
    var entity = this._getEntity();
    if (!entity || !this._hass) return;
    var status = this._getStatus(entity);

    var temp = this._localTemp !== null ? this._localTemp : this._getEffectiveTarget(status);
    var draftTemp = this._localTemp;
    var draftDirty = this._dirty;

    this._localTemp = null;
    this._dirty = false;
    this._startLoading("PermanentOverride");

    this._hass
      .callService("evohome", "set_zone_override", {
        entity_id: this._config.entity,
        setpoint: temp,
      })
      .catch(function (err) {
        console.error("Evohome permanent override failed:", err);
        this._localTemp = draftTemp;
        this._dirty = draftDirty;
        this._stopLoading();
      }.bind(this));
  }

  _cancelOverride() {
    if (!this._hass) return;

    this._localTemp = null;
    this._dirty = false;
    this._startLoading("FollowSchedule");

    this._hass
      .callService("button", "press", {
        entity_id: this._config.clear_override_entity,
      })
      .catch(function (err) {
        console.error("Evohome cancel override failed:", err);
        this._stopLoading();
      }.bind(this));
  }

  _discardOverrideDraft() {
    this._localTemp = null;
    this._durationMins = 60;
    this._showCustomDuration = false;
    this._dirty = false;
    this._render();
  }

  _toggleHvac() {
    var entity = this._getEntity();
    if (!entity || !this._hass) return;
    var newMode = entity.state === "heat" ? "off" : "heat";

    this._startLoading(null);

    this._hass
      .callService("climate", "set_hvac_mode", {
        entity_id: this._config.entity,
        hvac_mode: newMode,
      })
      .catch(function (err) {
        console.error("HVAC toggle failed:", err);
        this._stopLoading();
      }.bind(this));
  }

  _toggleExpanded() {
    this._expanded = !this._expanded;
    if (this._expanded && !this._schedule.draft && !this._schedule.busy) {
      this._schedule.attempted = false;
    }
    this._render();
  }

  _scheduleToday() {
    var timeZone = this._hass.config?.time_zone;
    var weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone }).format();
    return EVOHOME_SCHEDULE_DAYS.indexOf(weekday);
  }

  _scheduleLimits() {
    var attrs = this._hass.states[this._config.schedule_entity]?.attributes;
    // The schedule action always accepts Celsius and limits it to 5–35.
    if (this._hass.config?.unit_system?.temperature === "\u00B0F") {
      return { min: 5, max: 35 };
    }
    return { min: Math.max(5, attrs?.min_temp ?? 5), max: Math.min(35, attrs?.max_temp ?? 35) };
  }

  _validateSchedule(week, { min, max }) {
    return week.map((points, day) => {
      var name = EVOHOME_SCHEDULE_DAYS[day];
      if (points.length < 1 || points.length > EVOHOME_MAX_SWITCHPOINTS) {
        throw new Error(name + ": enter 1 to 6 change points.");
      }
      var times = new Set();
      var switchpoints = points.map(({ time, temp }) => {
        if (!EVOHOME_SCHEDULE_TIME.test(time)) {
          throw new Error(name + ": enter times in 10-minute increments.");
        }
        if (times.has(time)) {
          throw new Error(name + ": " + time + " is used more than once.");
        }
        times.add(time);
        var value = Number(temp);
        if (temp == null || String(temp).trim() === "" || !Number.isFinite(value) || value < min || value > max) {
          throw new Error(name + ": enter temperatures from " + min + " to " + max + " \u00B0C.");
        }
        return { time_of_day: time, heat_setpoint: value };
      });
      switchpoints.sort((a, b) => a.time_of_day.localeCompare(b.time_of_day));
      return { day_of_week: name, switchpoints };
    });
  }

  _schedulePoints(days) {
    return days.map(({ switchpoints }) => switchpoints.map(({ time_of_day, heat_setpoint }) =>
      ({ time: time_of_day, temp: heat_setpoint })
    ));
  }

  _decodeSchedule(days) {
    if (!Array.isArray(days) || days.length !== EVOHOME_SCHEDULE_DAYS.length) {
      throw new Error("The controller did not return a full week.");
    }
    var ordered = EVOHOME_SCHEDULE_DAYS.map((day) => {
      var entry = days.find((item) => item?.day_of_week === day);
      if (!Array.isArray(entry?.switchpoints) || entry.switchpoints.some((point) =>
        typeof point?.time_of_day !== "string" || typeof point.heat_setpoint !== "number"
      )) {
        throw new Error("The controller returned an invalid schedule for " + day + ".");
      }
      return entry;
    });
    return this._schedulePoints(this._validateSchedule(this._schedulePoints(ordered), { min: 5, max: 35 }));
  }

  async _loadSchedule() {
    var state = this._schedule;
    if (state.busy || state.draft) return;
    var target = { entity_id: this._config.schedule_entity };
    state.attempted = true;
    state.busy = "Loading schedule\u2026";
    state.error = "";
    state.notice = "";
    state.missing = false;
    state.day ??= this._scheduleToday();
    this._renderSchedule();
    try {
      var result = await this._hass.callService("evohome_tcc", "get_schedule", {}, target, false, true);
      state.saved = this._decodeSchedule(result?.response?.[target.entity_id]?.schedule);
    } catch (error) {
      var details = error?.error || error;
      state.missing = details?.translation_domain === "evohome_tcc" && details.translation_key === "no_schedule";
      if (state.missing) {
        state.saved = null;
      } else {
        state.error = "Could not load the schedule: " + (details?.message || "Unknown error");
      }
    } finally {
      state.busy = null;
      if (state === this._schedule) this._renderSchedule();
    }
  }

  async _saveSchedule() {
    var state = this._schedule;
    if (!state.draft || state.busy) return;
    var schedule;
    try {
      schedule = this._validateSchedule(state.draft, this._scheduleLimits());
    } catch (error) {
      state.error = error.message;
      this._renderSchedule();
      return;
    }
    var target = { entity_id: this._config.schedule_entity };
    state.busy = "Saving schedule\u2026";
    state.error = "";
    this._renderSchedule();
    try {
      await this._hass.callService("evohome_tcc", "set_schedule", { schedule }, target, false);
      state.saved = this._schedulePoints(schedule);
      state.draft = null;
      state.copyDays = null;
      state.missing = false;
      state.notice = "Schedule saved.";
    } catch (error) {
      state.error = "Could not save the schedule: " + (error?.message || error?.error?.message || "Unknown error");
    } finally {
      state.busy = null;
      if (state === this._schedule) this._renderSchedule();
    }
  }

  _buildScheduleTimeline(week, day) {
    var points = week[day];
    if (points[0].time !== "00:00") {
      var previous = week[(day + 6) % 7];
      points = [{ time: "00:00", temp: previous[previous.length - 1].temp, carry: true }, ...points];
    }
    var minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    var bars = "";
    points.forEach(({ time, temp, carry }, i) => {
      var end = points[i + 1]?.time || "24:00";
      var span = minutes(end) - minutes(time);
      var color = this._tempColor(temp);
      var temperature = temp + "\u00B0C";
      var label = time + "\u2013" + end + ": " + temperature + (carry ? " (carryover)" : "");
      bars += '<div class="schedule-segment" id="schedule-segment-' + i + '" role="img" tabindex="0" style="flex:' + span + ';background:' + color +
        '" aria-label="' + label + '"><span aria-hidden="true">' + temperature + "</span></div>";
    });
    return '<div class="schedule-timeline" role="group" aria-label="Scheduled temperatures"><div class="schedule-track">' +
      bars + '</div><div class="schedule-axis" aria-hidden="true"><span>00:00</span><span>12:00</span><span>24:00</span></div></div>';
  }

  _renderSchedule(focusId) {
    var panel = this.shadowRoot.getElementById("weekly-schedule");
    if (!panel) return;
    var state = this._schedule;
    var focused = this.shadowRoot.activeElement;
    if (!focusId && panel.contains(focused)) focusId = focused.id;
    var day = state.day;
    var buttons = "";
    var content = "";
    var daySelect = "";
    if (state.saved || state.draft) {
      daySelect = '<label>Day <select id="schedule-day"' + (state.busy ? " disabled" : "") + ">" +
        EVOHOME_SCHEDULE_DAYS.map((name, i) =>
        '<option value="' + i + '"' + (day === i ? " selected" : "") + ">" + name + "</option>"
      ).join("") + "</select></label>";
    }
    if (state.busy) {
      content = '<p role="status">' + state.busy + "</p>";
    } else if (state.draft) {
      var points = state.draft[day];
      var { min, max } = this._scheduleLimits();
      content = '<p>Set 1 to 6 changes per day, in 10-minute increments.</p>';
      points.forEach(({ time, temp }, i) => {
        content += '<div class="schedule-edit-row"><label>Time <input type="time" step="600" ' +
          'id="schedule-time-' + i + '" data-point="' + i + '" data-field="time" value="' + this._escapeHtml(time) +
          '"></label><label>Temp (\u00B0C) <input type="number" step="any" min="' + min + '" max="' + max +
          '" id="schedule-temp-' + i + '" data-point="' + i + '" data-field="temp" value="' + this._escapeHtml(temp) +
          '"></label><button class="dur-btn" id="schedule-remove-' + i + '" data-remove="' + i +
          '" aria-label="Remove change ' + (i + 1) + '"' + (points.length === 1 ? " disabled" : "") + '>Remove</button></div>';
      });
      buttons = '<button class="dur-btn" id="schedule-add"' +
        (points.length >= EVOHOME_MAX_SWITCHPOINTS ? " disabled" : "") + '>Add change</button>' +
        '<button class="dur-btn" id="schedule-copy" aria-expanded="' + Boolean(state.copyDays) +
        '" aria-controls="schedule-copy-options">Copy to other days</button>' +
        '<button class="dur-btn active" id="schedule-save">Save week</button>' +
        '<button class="dur-btn" id="schedule-discard">Discard</button>';
    } else {
      if (state.saved) content = this._buildScheduleTimeline(state.saved, day);
      if (state.missing) content = "<p>No weekly schedule is set for this room.</p>";
      if ((state.saved && !state.error) || state.missing) {
        buttons += '<button class="dur-btn" id="schedule-edit">' +
          (state.missing ? "Create schedule" : "Edit schedule") + "</button>";
      }
      if (state.error) buttons += '<button class="dur-btn" id="schedule-retry">Retry</button>';
    }
    var copyOptions = "";
    if (state.draft && !state.busy) {
      copyOptions = '<fieldset id="schedule-copy-options"' + (state.copyDays ? "" : " hidden") +
        '><legend>Replace schedules with ' + EVOHOME_SCHEDULE_DAYS[day] + '\'s changes</legend>' +
        '<div class="schedule-copy-days">' + EVOHOME_SCHEDULE_DAYS.map((name, i) =>
          i === day ? "" : '<label><input type="checkbox" id="schedule-copy-day-' + i + '" data-copy-day="' + i +
            '"' + (state.copyDays?.has(i) ? " checked" : "") + '> ' + name + "</label>"
        ).join("") + '</div><button class="dur-btn" id="schedule-copy-apply"' +
        (!state.copyDays?.size ? " disabled" : "") + '>Copy to selected days</button></fieldset>';
    }
    panel.innerHTML = '<div class="schedule-heading"><strong>Weekly schedule</strong>' + daySelect + "</div>" +
      content + (state.error ? '<p role="alert">' + this._escapeHtml(state.error) + "</p>" : "") +
      (state.notice ? '<p role="status">' + state.notice + "</p>" : "") +
      '<div class="schedule-actions">' + buttons + "</div>" + copyOptions;

    panel.onchange = (event) => {
      var copyDay = event.target.dataset.copyDay;
      if (copyDay !== undefined && state.copyDays) {
        if (event.target.checked) state.copyDays.add(Number(copyDay));
        else state.copyDays.delete(Number(copyDay));
        this.shadowRoot.getElementById("schedule-copy-apply").disabled = !state.copyDays.size;
        return;
      }
      if (event.target.id !== "schedule-day") return;
      state.day = Number(event.target.value);
      state.copyDays = null;
      state.notice = "";
      this._renderSchedule();
    };
    panel.oninput = (event) => {
      var { field, point } = event.target.dataset;
      if (field && state.draft && !state.busy) {
        state.draft[state.day][point][field] = event.target.value;
      }
    };
    panel.onclick = (event) => {
      var button = event.target.closest("button");
      if (!button || state.busy) return;
      if (button.id === "schedule-save") return this._saveSchedule();
      if (button.id === "schedule-retry") return this._loadSchedule();
      var nextFocus;
      if (button.id === "schedule-edit") {
        state.draft = state.saved
          ? state.saved.map((points) => points.map((point) => ({ ...point })))
          : EVOHOME_SCHEDULE_DAYS.map(() => [{ time: "00:00", temp: "" }]);
        nextFocus = "schedule-time-0";
      } else if (button.id === "schedule-discard") {
        state.draft = null;
        state.copyDays = null;
        nextFocus = "schedule-edit";
      } else if (button.id === "schedule-copy") {
        state.copyDays = state.copyDays ? null : new Set(
          EVOHOME_SCHEDULE_DAYS.map((_, i) => i).filter((i) => i !== state.day)
        );
        if (state.copyDays) nextFocus = "schedule-copy-day-" + state.copyDays.values().next().value;
      } else if (button.id === "schedule-copy-apply" && state.copyDays?.size) {
        for (var destination of state.copyDays) {
          state.draft[destination] = state.draft[state.day].map((point) => ({ ...point }));
        }
        state.copyDays = null;
        state.error = "";
        state.notice = "Copied to selected days. Save week to apply.";
        return this._renderSchedule("schedule-copy");
      } else if (button.id === "schedule-add") {
        state.draft[state.day].push({ time: "", temp: "" });
        nextFocus = "schedule-time-" + (state.draft[state.day].length - 1);
      } else if (button.dataset.remove !== undefined) {
        var points = state.draft[state.day];
        var index = Number(button.dataset.remove);
        points.splice(index, 1);
        nextFocus = "schedule-time-" + Math.min(index, points.length - 1);
      }
      state.error = "";
      state.notice = "";
      this._renderSchedule(nextFocus);
    };
    if (focusId) this.shadowRoot.getElementById(focusId)?.focus();
  }

  _startCountdown() {
    if (this._countdownInterval) clearInterval(this._countdownInterval);
    var self = this;
    this._countdownInterval = setInterval(function () {
      var el = self.shadowRoot.querySelector(".countdown");
      if (!el) return;
      var entity = self._getEntity();
      if (!entity) return;
      var status = self._getStatus(entity);
      if (status.overrideUntil) {
        var remaining = self._timeRemaining(status.overrideUntil);
        if (remaining) el.textContent = remaining;
      }
    }, 30000);
  }

  disconnectedCallback() {
    if (this._countdownInterval) clearInterval(this._countdownInterval);
    if (this._loadingTimeout) clearTimeout(this._loadingTimeout);
  }

  _buildStyles(accentColor) {
    var accentBarCss = this._config.show_accent_bar
      ? "ha-card { border-top: 4px solid " + accentColor + "; }"
      : "";

    return [
      ":host {",
      "  --card-bg: var(--ha-card-background, var(--card-background-color, #fff));",
      "  --primary-text: var(--primary-text-color, #212121);",
      "  --secondary-text: var(--secondary-text-color, #727272);",
      "  --evo-red: #fc0000;",
      "  --evo-orange: #fc6c28;",
      "  --evo-amber: #fc9828;",
      "  --evo-green: #7cbc58;",
      "  --evo-blue: #6ca4fc;",
      "  --evo-grey: #9c9c9c;",
      "  --divider: var(--divider-color, #e0e0e0);",
      "}",
      "ha-card { padding: 0; overflow: hidden; position: relative; }",
      accentBarCss,
      ".card-content { padding: 16px 20px; }",
      "",
      ".loading-overlay { position:absolute; top:0; left:0; right:0; bottom:0; background:rgba(255,255,255,0.7); display:flex; align-items:center; justify-content:center; z-index:10; border-radius:var(--ha-card-border-radius, 12px); }",
      "@keyframes spin { 0% { transform:rotate(0deg); } 100% { transform:rotate(360deg); } }",
      ".spinner { width:36px; height:36px; border:3px solid var(--divider); border-top-color:var(--evo-blue); border-radius:50%; animation:spin 0.8s linear infinite; }",
      "",
      "/* Header */",
      ".header { display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; }",
      ".header.collapsible { cursor:pointer; }",
      ".header-left { display:flex; align-items:center; gap:10px; }",
      ".room-name { font-size:1.1em; font-weight:600; color:var(--primary-text); }",
      ".mode-badge { display:inline-block; font-size:0.65em; font-weight:600; padding:2px 8px; border-radius:10px; letter-spacing:0.02em; text-transform:uppercase; }",
      ".mode-badge.schedule { background:var(--evo-green); color:white; }",
      ".mode-badge.override { background:var(--evo-orange); color:white; }",
      ".mode-badge.permanent { background:var(--evo-red); color:white; }",
      ".mode-badge.off { background:var(--evo-grey); color:white; }",
      ".mode-badge[role=img] { display:inline-flex; align-items:center; padding:3px 6px; }",
      ".mode-badge ha-icon { --mdc-icon-size:16px; }",
      ".hvac-toggle { cursor:pointer; background:none; border:1px solid var(--divider); border-radius:8px; padding:4px 10px; font-size:0.75em; color:var(--secondary-text); transition:all 0.2s; }",
      ".hvac-toggle:hover { border-color:var(--evo-blue); color:var(--evo-blue); }",
      "",
      "/* Faults */",
      ".faults { background:var(--evo-red); color:white; padding:6px 12px; border-radius:8px; margin-bottom:12px; font-size:0.8em; display:flex; align-items:center; gap:6px; }",
      "",
      "/* Temperature section */",
      ".temp-section { display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; }",
      ".current-temp-block { text-align:left; }",
      ".current-temp-label { font-size:0.65em; color:var(--secondary-text); text-transform:uppercase; letter-spacing:0.05em; margin-bottom:2px; }",
      ".current-temp { font-size:3em; font-weight:300; line-height:1; }",
      ".current-temp .unit { font-size:0.4em; vertical-align:super; }",
      ".target-control { display:flex; align-items:center; gap:4px; }",
      ".temp-btn { width:36px; height:36px; border-radius:50%; border:1.5px solid var(--divider); background:var(--card-bg); font-size:1.2em; cursor:pointer; display:flex; align-items:center; justify-content:center; transition:all 0.15s; user-select:none; line-height:1; padding:0; }",
      ".temp-btn.up { color:var(--evo-red); border-color:var(--evo-red); }",
      ".temp-btn.up:hover { background:rgba(252,0,0,0.06); }",
      ".temp-btn.down { color:var(--evo-blue); border-color:var(--evo-blue); }",
      ".temp-btn.down:hover { background:rgba(108,164,252,0.06); }",
      ".temp-btn:active { transform:scale(0.93); }",
      ".target-temp-display { text-align:center; min-width:60px; }",
      ".target-temp-label { font-size:0.65em; color:var(--secondary-text); text-transform:uppercase; letter-spacing:0.05em; }",
      ".target-temp-value { font-size:1.6em; font-weight:500; line-height:1.1; }",
      ".target-temp-value .unit { font-size:0.4em; vertical-align:super; }",
      "",
      "/* Schedule line */",
      ".schedule-line { font-size:0.8em; color:var(--secondary-text); margin-bottom:12px; padding:0 2px; }",
      ".schedule-line span { color:var(--primary-text); font-weight:500; }",
      ".weekly-schedule { border-top:1px solid var(--divider); margin-top:12px; padding-top:12px; font-size:0.9em; }",
      ".schedule-heading, .schedule-actions, .schedule-edit-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }",
      ".schedule-heading { justify-content:space-between; margin-bottom:8px; }",
      ".schedule-edit-row { margin-bottom:8px; }",
      ".weekly-schedule input, .weekly-schedule select { border:1px solid var(--divider); border-radius:8px; padding:4px; background:var(--card-bg); color:var(--primary-text); font:inherit; }",
      ".weekly-schedule input[type=number] { width:5em; }",
      ".weekly-schedule button:disabled { opacity:0.5; cursor:default; }",
      ".weekly-schedule [role=alert] { color:var(--error-color, #b92525); }",
      ".schedule-track { display:flex; position:relative; min-height:24px; }",
      ".schedule-segment { display:grid; grid-template-columns:minmax(0, 1fr); place-items:center; min-width:0; color:#111; font-size:0.85em; font-weight:600; }",
      ".schedule-segment:first-child { border-radius:4px 0 0 4px; }",
      ".schedule-segment:last-child { border-radius:0 4px 4px 0; }",
      ".schedule-segment:only-child { border-radius:4px; }",
      ".schedule-segment span { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }",
      ".schedule-segment:focus-visible { outline:2px solid var(--primary-text); z-index:1; }",
      ".schedule-segment:is(:hover, :focus-visible)::after { content:attr(aria-label); position:absolute; inset-inline:0; bottom:100%; z-index:2; padding:3px; border-radius:4px; background:var(--primary-text); color:var(--card-bg); text-align:center; pointer-events:none; }",
      ".schedule-axis { display:flex; justify-content:space-between; color:var(--secondary-text); font-size:0.8em; margin-top:3px; }",
      ".schedule-timeline { margin-bottom:8px; }",
      "#schedule-copy-options { margin:8px 0 0; border:1px solid var(--divider); border-radius:8px; }",
      ".schedule-copy-days { display:flex; flex-wrap:wrap; gap:4px 12px; margin-bottom:8px; }",
      "",
      "/* Override info */",
      ".override-info { border-radius:8px; padding:10px 12px; margin-bottom:12px; font-size:0.8em; }",
      ".override-info.temp { background:rgba(252,108,40,0.08); border:1px solid rgba(252,108,40,0.2); }",
      ".override-info.perm { background:rgba(252,0,0,0.08); border:1px solid rgba(252,0,0,0.2); }",
      ".override-row { display:flex; justify-content:space-between; align-items:center; }",
      ".countdown { font-weight:600; color:var(--evo-orange); }",
      ".countdown.permanent { color:var(--evo-red); }",
      ".override-detail { margin-top:3px; font-size:0.9em; color:var(--secondary-text); }",
      "",
      "/* Controls panel */",
      ".controls-panel { overflow:hidden; transition:max-height 0.25s ease, opacity 0.2s ease; }",
      ".controls-panel.hidden { max-height:0; opacity:0; margin:0; }",
      ".controls-panel.visible { max-height:300px; opacity:1; }",
      "",
      "/* Duration */",
      ".duration-section { margin-bottom:12px; }",
      ".duration-label { color:var(--secondary-text); font-size:0.8em; margin-bottom:6px; display:block; }",
      ".duration-buttons { display:flex; gap:5px; flex-wrap:wrap; }",
      ".dur-btn { padding:6px 11px; border:1.5px solid var(--divider); border-radius:8px; background:var(--card-bg); color:var(--primary-text); font-size:0.8em; font-weight:500; cursor:pointer; transition:all 0.15s; font-family:inherit; }",
      ".dur-btn:hover { border-color:var(--evo-blue); color:var(--evo-blue); }",
      ".dur-btn.active { background:var(--evo-blue); color:white; border-color:var(--evo-blue); }",
      ".dur-btn:active { transform:scale(0.95); }",
      ".duration-end-time { font-size:0.75em; color:var(--secondary-text); margin-top:5px; }",
      ".custom-duration { display:flex; align-items:center; gap:6px; margin-top:6px; }",
      ".custom-duration select { padding:6px 8px; border:1.5px solid var(--divider); border-radius:8px; font-size:0.85em; background:var(--card-bg); color:var(--primary-text); font-family:inherit; cursor:pointer; }",
      ".custom-duration select:focus { outline:none; border-color:var(--evo-blue); }",
      ".custom-duration-label { font-size:0.8em; color:var(--secondary-text); }",
      "",
      "/* Actions */",
      ".actions { display:flex; gap:8px; flex-wrap:wrap; }",
      ".btn { flex:1; padding:9px 12px; border:none; border-radius:8px; font-size:0.8em; font-weight:600; cursor:pointer; transition:all 0.15s; font-family:inherit; min-width:0; }",
      ".btn:active { transform:scale(0.97); }",
      ".btn-override { background:var(--evo-blue); color:white; }",
      ".btn-override:hover { filter:brightness(1.1); }",
      ".btn-permanent { background:var(--evo-red); color:white; }",
      ".btn-permanent:hover { filter:brightness(1.1); }",
      ".btn-cancel { background:transparent; color:var(--evo-green); border:1.5px solid var(--evo-green); }",
      ".btn-cancel:hover { background:rgba(124,188,88,0.08); }",
      ".btn-discard { background:transparent; color:var(--primary-text); border:1.5px solid var(--divider); }",
      ".btn-discard:hover { border-color:var(--evo-blue); }",
      "",
      "/* Compact mode */",
      ".compact-row { display:flex; align-items:center; justify-content:space-between; cursor:pointer; }",
      ".compact-left { display:flex; align-items:center; gap:10px; }",
      ".compact-name { font-size:1em; font-weight:600; color:var(--primary-text); }",
      ".compact-temps { display:flex; align-items:baseline; gap:16px; }",
      ".compact-current { font-size:1.8em; font-weight:300; line-height:1; }",
      ".compact-current .unit { font-size:0.4em; vertical-align:super; }",
      ".compact-target { font-size:1em; color:var(--secondary-text); }",
      ".compact-target .val { font-weight:500; }",
      ".compact-target .unit { font-size:0.8em; }",
    ].join("\n");
  }

  _buildHoursOptions() {
    var currentH = Math.floor(this._durationMins / 60);
    var html = "";
    for (var i = 0; i <= 23; i++) {
      var sel = i === currentH ? " selected" : "";
      html += "<option value='" + i + "'" + sel + ">" + i + "</option>";
    }
    return html;
  }

  _buildMinsOptions() {
    var currentM = this._durationMins % 60;
    var html = "";
    for (var i = 0; i < 60; i += 5) {
      var sel = false;
      if (i <= currentM && (i + 5) > currentM) sel = true;
      var selAttr = sel ? " selected" : "";
      var label = String(i).padStart(2, "0");
      html += "<option value='" + i + "'" + selAttr + ">" + label + "</option>";
    }
    return html;
  }

  _buildModeBadge(isOff, isPerm, isOver) {
    if (isOff) return '<span class="mode-badge off">Off</span>';
    var [mode, label, icon] = isPerm ? ["permanent", "Permanent", "lock-outline"]
      : isOver ? ["override", "Override", "timer-outline"]
        : ["schedule", "Schedule", "calendar-clock"];
    return '<span class="mode-badge ' + mode + '" role="img" aria-label="' + label + '" title="' + label +
      '"><ha-icon icon="mdi:' + icon + '" aria-hidden="true"></ha-icon></span>';
  }

  _render() {
    var entity = this._getEntity();

    if (!entity) {
      var escapedEntity = this._escapeHtml(this._config.entity || "");
      this.shadowRoot.innerHTML =
        "<ha-card><div style='padding:16px;color:red;'>Entity not found: " +
        escapedEntity +
        "</div></ha-card>";
      return;
    }

    var s = this._getStatus(entity);
    var isOver = this._isOverride(s);
    var isTemp = s.setpointMode === "TemporaryOverride";
    var isPerm = s.setpointMode === "PermanentOverride";
    var isOff = s.hvacMode === "off";
    var badgeHtml = this._buildModeBadge(isOff, isPerm, isOver);
    var hasFaults = s.activeFaults && s.activeFaults.length > 0;

    var effectiveTarget = this._getEffectiveTarget(s);
    var displayTemp = this._localTemp !== null ? this._localTemp : effectiveTarget;

    var remaining = isTemp ? this._timeRemaining(s.overrideUntil) : null;

    var currentTempColor = isOff ? "#9c9c9c" : this._tempColor(s.currentTemp);
    var targetTempColor = isOff ? "#9c9c9c" : this._tempColor(displayTemp);
    var accentColor = currentTempColor;

    var loadingHtml = this._loading
      ? '<div class="loading-overlay"><div class="spinner"></div></div>'
      : "";

    // Compact mode
    if (this._config.compact && !this._expanded && !this._dirty && !this._loading) {
      var compCurrentStr = s.currentTemp !== null && s.currentTemp !== undefined
        ? s.currentTemp.toFixed(1) : "\u2014";
      var compTargetStr = displayTemp !== null && displayTemp !== undefined
        ? displayTemp.toFixed(1) : "\u2014";

      var compCurrentPill = this._compactPillStyle(s.currentTemp);
      var compTargetPill = this._compactPillStyle(displayTemp);

      var compCurrentStyle = compCurrentPill
        ? compCurrentPill
        : "color:" + currentTempColor + ";";
      var compTargetStyle = compTargetPill
        ? compTargetPill
        : "color:" + targetTempColor + ";";

      var compactFriendlyName = this._escapeHtml(s.friendlyName);
      var compactHtml = [
        "<ha-card>",
        "<style>",
        this._buildStyles(accentColor),
        "</style>",
        '<div class="card-content">',
        '<div class="compact-row" id="compact-expand">',
        '<div class="compact-left">',
        '<span class="compact-name">' + compactFriendlyName + "</span>",
        badgeHtml,
        "</div>",
        '<div class="compact-temps">',
        '<span class="compact-current" style="' + compCurrentStyle + '">' + compCurrentStr + '<span class="unit">\u00B0C</span></span>',
        '<span class="compact-target">\u2192 <span class="val" style="' + compTargetStyle + '">' + compTargetStr + '</span><span class="unit">\u00B0C</span></span>',
        "</div>",
        "</div>",
        "</div>",
        "</ha-card>",
      ].join("\n");

      this.shadowRoot.innerHTML = compactHtml;
      var self = this;
      var expandBtn = this.shadowRoot.getElementById("compact-expand");
      if (expandBtn) expandBtn.addEventListener("click", function () { self._toggleExpanded(); });
      return;
    }

    // HVAC toggle
    var hvacHtml = "";
    if (this._config.show_hvac_toggle) {
      var hvacLabel = isOff ? "Turn on" : "Turn off";
      hvacHtml = '<button class="hvac-toggle" id="hvac-toggle">' + hvacLabel + "</button>";
    }

    // Faults
    var faultsHtml = "";
    if (hasFaults) {
      var faultTexts = [];
      for (var i = 0; i < s.activeFaults.length; i++) {
        faultTexts.push(this._escapeHtml(s.activeFaults[i].faultType || "Fault detected"));
      }
      faultsHtml =
        '<div class="faults"><span>\u26A0</span><span>' +
        faultTexts.join(", ") +
        "</span></div>";
    }

    // Temps
    var currentTempStr = s.currentTemp !== null && s.currentTemp !== undefined
      ? s.currentTemp.toFixed(1) : "\u2014";
    var targetTempStr = displayTemp !== null && displayTemp !== undefined
      ? displayTemp.toFixed(1) : "\u2014";

    // Pill styles
    var currentPillStyle = this._pillStyle(s.currentTemp);
    var targetPillStyle = this._pillStyle(displayTemp);

    var currentInlineStyle = currentPillStyle
      ? currentPillStyle
      : "color:" + currentTempColor + ";";
    var targetInlineStyle = targetPillStyle
      ? targetPillStyle
      : "color:" + targetTempColor + ";";

    // Schedule line
    var schedSpTemp = s.thisSpTemp !== undefined && s.thisSpTemp !== null
      ? s.thisSpTemp + "\u00B0" : "\u2014";
    var nextTime = this._formatTime(s.nextSpFrom);
    var nextDate = this._formatDate(s.nextSpFrom);
    var nextTemp = s.nextSpTemp !== undefined && s.nextSpTemp !== null
      ? s.nextSpTemp + "\u00B0" : "\u2014";

    var nextLabel = nextDate && nextDate !== "today" ? nextDate + " " + nextTime : nextTime;

    var scheduleLine = '<div class="schedule-line">' +
      '<span>' + schedSpTemp + '</span> scheduled \u00B7 next <span>' + nextLabel + '</span> \u2192 <span>' + nextTemp + '</span>' +
      '</div>';

    // Override info
    var overrideInfoHtml = "";
    if (isOver) {
      var overTarget = s.targetHeatTemp !== undefined ? s.targetHeatTemp + "\u00B0C" : "";
      var rightSide = "";
      var infoClass = isTemp ? "override-info temp" : "override-info perm";

      if (isTemp && remaining) {
        rightSide = '<span class="countdown">' + remaining + "</span>";
      } else if (isPerm) {
        rightSide = '<span class="countdown permanent">Permanent</span>';
      }

      overrideInfoHtml = '<div class="' + infoClass + '">';
      overrideInfoHtml += '<div class="override-row"><span>Override to ' + overTarget + "</span>" + rightSide + "</div>";

      if (isTemp && s.overrideUntil) {
        var untilDateStr = this._formatDate(s.overrideUntil);
        var untilLabel = "Until " + this._formatTime(s.overrideUntil);
        if (untilDateStr && untilDateStr !== "today") {
          untilLabel += " " + untilDateStr;
        }
        overrideInfoHtml += '<div class="override-detail">' + untilLabel + "</div>";
      }

      overrideInfoHtml += "</div>";
    }

    // Controls
    var showControls = this._dirty || isOver;
    var controlsClass = showControls ? "controls-panel visible" : "controls-panel hidden";

    // Duration
    var presets = [
      { label: "30m", mins: 30 },
      { label: "1h", mins: 60 },
      { label: "2h", mins: 120 },
      { label: "3h", mins: 180 },
    ];
    var isPreset = false;
    var durButtonsHtml = "";
    for (var p = 0; p < presets.length; p++) {
      var activeClass = this._durationMins === presets[p].mins && !this._showCustomDuration ? " active" : "";
      if (activeClass) isPreset = true;
      durButtonsHtml += '<button class="dur-btn' + activeClass + '" data-mins="' + presets[p].mins + '">' + presets[p].label + "</button>";
    }
    var customActiveClass = this._showCustomDuration || !isPreset ? " active" : "";
    durButtonsHtml += '<button class="dur-btn' + customActiveClass + '" id="custom-dur-btn">Custom</button>';

    var endTimeStr = this._durationToEndTime(this._durationMins);
    var durationHoursStr = Math.floor(this._durationMins / 60) + "h " + (this._durationMins % 60) + "m";

    var customHtml = "";
    if (this._showCustomDuration || !isPreset) {
      customHtml = '<div class="custom-duration">' +
        '<select id="custom-hours">' + this._buildHoursOptions() + "</select>" +
        '<span class="custom-duration-label">hrs</span>' +
        '<select id="custom-mins">' + this._buildMinsOptions() + "</select>" +
        '<span class="custom-duration-label">mins</span>' +
        "</div>";
    }

    var durationSectionHtml =
      '<div class="duration-section">' +
      '<span class="duration-label">Duration</span>' +
      '<div class="duration-buttons">' + durButtonsHtml + "</div>" +
      customHtml +
      '<div class="duration-end-time">' + durationHoursStr + " \u2192 until " + endTimeStr + "</div>" +
      "</div>";

    // Actions
    var actionsHtml;
    if (this._dirty) {
      actionsHtml =
        '<div class="actions">' +
        '<button class="btn btn-override" id="apply-btn">' + (isOver ? "Update Override" : "Override") + '</button>' +
        '<button class="btn btn-permanent" id="perm-btn">Permanent</button>' +
        '<button class="btn btn-discard" id="discard-override-btn">Cancel</button>' +
        "</div>";
    } else if (isOver) {
      actionsHtml =
        '<div class="actions">' +
        '<button class="btn btn-cancel" id="cancel-btn">Back to Schedule</button>' +
        "</div>";
    } else {
      actionsHtml = "";
    }

    var controlsInner = "";
    if (showControls) {
      if (this._dirty) {
        controlsInner = durationSectionHtml + actionsHtml;
      } else {
        controlsInner = actionsHtml;
      }
    }

    // Assemble
    var friendlyName = this._escapeHtml(s.friendlyName);
    var canCollapse = this._config.compact && this._expanded && !this._dirty && !this._loading;
    var html = [
      "<ha-card>",
      loadingHtml,
      "<style>",
      this._buildStyles(accentColor),
      "</style>",
      '<div class="card-content">',
      '<div class="header' + (canCollapse ? " collapsible" : "") + '">',
      '<div class="header-left">',
      '<span class="room-name">' + friendlyName + "</span>",
      badgeHtml,
      "</div>",
      hvacHtml,
      "</div>",
      faultsHtml,
      '<div class="temp-section">',
      '<div class="current-temp-block">',
      '<div class="current-temp-label">Current</div>',
      '<div class="current-temp" style="' + currentInlineStyle + '">' + currentTempStr + '<span class="unit">\u00B0C</span></div>',
      "</div>",
      '<div class="target-control">',
      '<button class="temp-btn down" id="temp-down">\u2212</button>',
      '<div class="target-temp-display">',
      '<div class="target-temp-label">Target</div>',
      '<div class="target-temp-value" style="' + targetInlineStyle + '">' + targetTempStr + '<span class="unit">\u00B0C</span></div>',
      "</div>",
      '<button class="temp-btn up" id="temp-up">+</button>',
      "</div>",
      "</div>",
      scheduleLine,
      overrideInfoHtml,
      '<div class="' + controlsClass + '">',
      controlsInner,
      "</div>",
      this._config.schedule_entity && (!this._config.compact || this._expanded)
        ? '<section class="weekly-schedule" id="weekly-schedule" aria-label="Weekly schedule"></section>' : "",
      "</div>",
      "</ha-card>",
    ].join("\n");

    var scheduleFocus = this.shadowRoot.activeElement?.closest(".weekly-schedule")
      ? this.shadowRoot.activeElement.id : null;
    this.shadowRoot.innerHTML = html;
    if (this.shadowRoot.getElementById("weekly-schedule")) {
      this._renderSchedule(scheduleFocus);
      if (!this._schedule.attempted) this._loadSchedule();
    }

    // Bind events
    var self = this;
    var collapseHeader = this.shadowRoot.querySelector(".header.collapsible");
    var tempUp = this.shadowRoot.getElementById("temp-up");
    var tempDown = this.shadowRoot.getElementById("temp-down");
    var applyBtn = this.shadowRoot.getElementById("apply-btn");
    var permBtn = this.shadowRoot.getElementById("perm-btn");
    var cancelBtn = this.shadowRoot.getElementById("cancel-btn");
    var discardOverrideBtn = this.shadowRoot.getElementById("discard-override-btn");
    var hvacBtn = this.shadowRoot.getElementById("hvac-toggle");
    var customDurBtn = this.shadowRoot.getElementById("custom-dur-btn");
    var customHoursEl = this.shadowRoot.getElementById("custom-hours");
    var customMinsEl = this.shadowRoot.getElementById("custom-mins");

    if (collapseHeader) collapseHeader.addEventListener("click", function (e) {
      if (e.target.closest("button")) return;
      self._toggleExpanded();
    });
    if (tempUp) tempUp.addEventListener("click", function () { self._handleTempChange(0.5); });
    if (tempDown) tempDown.addEventListener("click", function () { self._handleTempChange(-0.5); });
    if (applyBtn) applyBtn.addEventListener("click", function () { self._applyOverride(); });
    if (permBtn) permBtn.addEventListener("click", function () { self._applyPermanentOverride(); });
    if (cancelBtn) cancelBtn.addEventListener("click", function () { self._cancelOverride(); });
    if (discardOverrideBtn) discardOverrideBtn.addEventListener("click", function () { self._discardOverrideDraft(); });
    if (hvacBtn) hvacBtn.addEventListener("click", function () { self._toggleHvac(); });

    if (customDurBtn) customDurBtn.addEventListener("click", function () { self._toggleCustomDuration(); });
    if (customHoursEl) customHoursEl.addEventListener("change", function (e) { self._handleCustomHours(e.target.value); });
    if (customMinsEl) customMinsEl.addEventListener("change", function (e) { self._handleCustomMins(e.target.value); });

    var durBtns = this.shadowRoot.querySelectorAll(".dur-btn[data-mins]");
    for (var d = 0; d < durBtns.length; d++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          self._setDuration(parseInt(btn.getAttribute("data-mins"), 10));
        });
      })(durBtns[d]);
    }

    this._startCountdown();
  }

  getCardSize() {
    if (this._config.compact && !this._expanded && !this._dirty && !this._loading) return 2;
    return 4;
  }
}

if (!customElements.get("evohome-zone-card")) {
  customElements.define("evohome-zone-card", EvohomeZoneCard);
}

class EvohomeHotWaterCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = {};
    this._hass = null;
    this._loading = false;
    this._expectedOperationMode = null;
    this._loadingTimeout = null;
    this._durationMins = 60;
    this._showCustomDuration = false;
    this._revertTimeout = null;
    this._bridgeTimeout = null;
    this._scheduledUntil = null;
    this._draftOperationMode = null;
    this._dirty = false;
    this._durationDirty = false;
  }

  static getStubConfig() {
    return { entity: "water_heater.dhw_controller" };
  }

  disconnectedCallback() {
    if (this._loadingTimeout) {
      clearTimeout(this._loadingTimeout);
      this._loadingTimeout = null;
    }
    if (this._revertTimeout) {
      clearTimeout(this._revertTimeout);
      this._revertTimeout = null;
    }
    if (this._bridgeTimeout) {
      clearTimeout(this._bridgeTimeout);
      this._bridgeTimeout = null;
    }
  }

  setConfig(config) {
    if (!config.entity) {
      throw new Error("You must define an entity (water_heater.xxx)");
    }
    this._config = {
      entity: config.entity,
      name: config.name || null,
    };
    this._loading = false;
    this._expectedOperationMode = null;
    this._durationMins = 60;
    this._showCustomDuration = false;
    this._scheduledUntil = null;
    this._draftOperationMode = null;
    this._dirty = false;
    this._durationDirty = false;
    if (this._revertTimeout) {
      clearTimeout(this._revertTimeout);
      this._revertTimeout = null;
    }
    if (this._bridgeTimeout) {
      clearTimeout(this._bridgeTimeout);
      this._bridgeTimeout = null;
    }
    this._render();
  }

  set hass(hass) {
    var oldHass = this._hass;
    this._hass = hass;

    if (!oldHass || !this._config.entity) {
      this._render();
      return;
    }

    var oldState = oldHass.states[this._config.entity];
    var newState = hass.states[this._config.entity];
    if (oldState !== newState) {
      if (newState) {
        var currentOpMode = String((newState.attributes || {}).operation_mode || "").toLowerCase();
        if (currentOpMode === "auto" && this._scheduledUntil) {
          this._scheduledUntil = null;
          if (this._revertTimeout) {
            clearTimeout(this._revertTimeout);
            this._revertTimeout = null;
          }
          if (this._bridgeTimeout) {
            clearTimeout(this._bridgeTimeout);
            this._bridgeTimeout = null;
          }
        }
      }
      if (this._loading && this._expectedOperationMode && newState) {
        var opMode = String((newState.attributes || {}).operation_mode || "").toLowerCase();
        if (opMode === this._expectedOperationMode) {
          this._clearLoading();
        }
      }
      this._render();
    }
  }

  _clearLoading() {
    this._loading = false;
    this._expectedOperationMode = null;
    if (this._loadingTimeout) {
      clearTimeout(this._loadingTimeout);
      this._loadingTimeout = null;
    }
  }

  _startLoading(expectedOperationMode) {
    this._loading = true;
    this._expectedOperationMode = expectedOperationMode;
    if (this._loadingTimeout) clearTimeout(this._loadingTimeout);
    var self = this;
    this._loadingTimeout = setTimeout(function () {
      self._clearLoading();
      self._render();
    }, 30000);
  }

  _escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  _formatTime(isoString) {
    if (!isoString) return "\u2014";
    var d = new Date(isoString);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  _formatDate(isoString) {
    if (!isoString) return "";
    var d = new Date(isoString);
    var now = new Date();
    var tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    if (d.toDateString() === now.toDateString()) return "today";
    if (d.toDateString() === tomorrow.toDateString()) return "tomorrow";
    return d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  }

  _stateColor(state) {
    var normalized = String(state || "").toLowerCase();
    if (normalized === "on") return "#fc0000";
    if (normalized === "off") return "#6ca4fc";
    return "#9c9c9c";
  }

  _getCurrentOperationMode() {
    if (!this._hass || !this._config.entity) return "auto";
    var entity = this._hass.states[this._config.entity];
    if (!entity) return "auto";
    return String((entity.attributes || {}).operation_mode || "").toLowerCase() || "auto";
  }

  _getEffectiveOperationMode() {
    return this._draftOperationMode || this._getCurrentOperationMode();
  }

  _clearDraft() {
    this._draftOperationMode = null;
    this._dirty = false;
    this._durationDirty = false;
  }

  _setDraftMode(mode) {
    if (this._loading) return;
    var normalized = String(mode || "").toLowerCase();
    if (normalized !== "auto" && normalized !== "on" && normalized !== "off") return;
    var currentMode = this._getCurrentOperationMode();
    this._draftOperationMode = normalized;
    this._dirty = normalized !== currentMode || this._durationDirty;
    this._render();
  }

  _setDuration(mins) {
    var next = parseInt(mins, 10);
    if (isNaN(next)) return;
    if (next < 1) next = 1;
    if (next > 1439) next = 1439;
    this._durationMins = next;
    this._showCustomDuration = next % 60 !== 0 || next > 180;
    var effectiveMode = this._getEffectiveOperationMode();
    if (effectiveMode !== "auto") {
      this._durationDirty = true;
      this._dirty = true;
    }
    this._render();
  }

  _toggleCustomDuration() {
    this._showCustomDuration = !this._showCustomDuration;
    this._render();
  }

  _handleCustomHours(value) {
    var hours = parseInt(value, 10);
    if (isNaN(hours) || hours < 0) hours = 0;
    if (hours > 23) hours = 23;
    var mins = this._durationMins % 60;
    this._setDuration(hours * 60 + mins);
  }

  _handleCustomMins(value) {
    var mins = parseInt(value, 10);
    if (isNaN(mins) || mins < 0) mins = 0;
    if (mins > 59) mins = 59;
    var hours = Math.floor(this._durationMins / 60);
    this._setDuration(hours * 60 + mins);
  }

  _durationToEndTime(mins) {
    var d = new Date();
    d.setMinutes(d.getMinutes() + mins);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  _buildHoursOptions() {
    var selected = Math.floor(this._durationMins / 60);
    var html = "";
    for (var i = 0; i <= 23; i++) {
      var sel = i === selected ? " selected" : "";
      html += "<option value='" + i + "'" + sel + ">" + i + "</option>";
    }
    return html;
  }

  _buildMinsOptions() {
    var selected = this._durationMins % 60;
    var html = "";
    for (var i = 0; i <= 55; i += 5) {
      var selAttr = i === selected ? " selected" : "";
      var label = String(i).padStart(2, "0");
      html += "<option value='" + i + "'" + selAttr + ">" + label + "</option>";
    }
    return html;
  }

  _scheduleResetToAuto(minutes) {
    if (this._revertTimeout) clearTimeout(this._revertTimeout);
    var durationMs = minutes * 60000;
    var self = this;
    this._scheduledUntil = new Date(Date.now() + durationMs).toISOString();
    this._revertTimeout = setTimeout(function () {
      self._setOperationMode("auto", true);
    }, durationMs);
  }

  _applyDraftChanges() {
    if (this._loading || !this._dirty) return Promise.resolve(false);
    var selectedMode = this._getEffectiveOperationMode();
    return this._setOperationMode(selectedMode, false).then(
      function (succeeded) {
        if (succeeded) this._clearDraft();
        this._render();
        return succeeded;
      }.bind(this)
    );
  }

  _getNextSetpointIso() {
    if (!this._hass || !this._config.entity) return null;
    var entity = this._hass.states[this._config.entity];
    if (!entity) return null;
    var attrs = entity.attributes || {};
    var status = attrs.status || {};
    var setpoints = status.setpoints || {};
    return setpoints.next_sp_from || null;
  }

  _scheduleBridgeIfNeeded(mode) {
    if (this._bridgeTimeout) {
      clearTimeout(this._bridgeTimeout);
      this._bridgeTimeout = null;
    }
    if (!this._scheduledUntil || mode === "auto") return;

    var nextSpIso = this._getNextSetpointIso();
    if (!nextSpIso) return;

    var endMs = Date.parse(this._scheduledUntil);
    var bridgeMs = Date.parse(nextSpIso) + 60000;
    if (isNaN(endMs) || isNaN(bridgeMs) || bridgeMs >= endMs) return;
    if (bridgeMs <= Date.now() + 5000) return;

    var self = this;
    var delay = Math.max(0, bridgeMs - Date.now());
    this._bridgeTimeout = setTimeout(function () {
      if (!self._scheduledUntil || Date.now() >= Date.parse(self._scheduledUntil)) return;
      self._setOperationMode(mode, true).finally(function () {
        self._scheduleBridgeIfNeeded(mode);
      });
    }, delay);
  }

  _setOperationMode(mode, isScheduledReset) {
    if (!this._hass || !this._config.entity || this._loading) return Promise.resolve(false);
    var normalized = String(mode || "").toLowerCase();
    if (normalized !== "auto" && normalized !== "on" && normalized !== "off") return Promise.resolve(false);

    if (normalized === "auto") {
      this._scheduledUntil = null;
      if (this._revertTimeout) {
        clearTimeout(this._revertTimeout);
        this._revertTimeout = null;
      }
      if (this._bridgeTimeout) {
        clearTimeout(this._bridgeTimeout);
        this._bridgeTimeout = null;
      }
    }

    this._startLoading(normalized);
    this._render();
    var succeeded = false;
    return this._hass
      .callService("water_heater", "set_operation_mode", {
        entity_id: this._config.entity,
        operation_mode: normalized,
      })
      .then(function () {
        succeeded = true;
      })
      .catch(function (err) {
        console.error("Failed to set hot water operation mode:", err);
      })
      .finally(
        function () {
          if (succeeded && normalized !== "auto" && !isScheduledReset) {
            this._scheduleResetToAuto(this._durationMins);
          }
          if (succeeded && normalized !== "auto") {
            this._scheduleBridgeIfNeeded(normalized);
          }
          // Keep spinner visible until hass state confirms expected mode.
          if (!succeeded) {
            this._clearLoading();
          }
          this._render();
        }.bind(this)
      )
      .then(function () {
        return succeeded;
      });
  }

  _render() {
    if (!this.shadowRoot) return;

    if (!this._hass || !this._config.entity) {
      this.shadowRoot.innerHTML = '<ha-card><div style="padding:16px;">Loading...</div></ha-card>';
      return;
    }

    var entity = this._hass.states[this._config.entity];
    if (!entity) {
      this.shadowRoot.innerHTML =
        '<ha-card><div style="padding:16px; color:#c62828;">Entity not found: ' +
        this._escapeHtml(this._config.entity) +
        "</div></ha-card>";
      return;
    }

    var attrs = entity.attributes || {};
    var status = attrs.status || {};
    var setpoints = status.setpoints || {};
    var stateStatus = status.state_status || {};
    var tempStatus = status.temperature_status || {};
    var activeFaults = status.activeFaults || status.active_faults || [];

    var friendlyName = this._config.name || attrs.friendly_name || "Hot Water";
    var currentTemp = attrs.current_temperature;
    if (currentTemp === null || currentTemp === undefined) {
      currentTemp = tempStatus.temperature;
    }
    var currentTempStr = currentTemp === null || currentTemp === undefined ? "\u2014" : Number(currentTemp).toFixed(1);

    var operationMode = String(attrs.operation_mode || "").toLowerCase() || "auto";
    var operationList = attrs.operation_list || ["auto", "on", "off"];
    var effectiveOperationMode = this._getEffectiveOperationMode();
    var thisFrom = setpoints.this_sp_from || null;
    var thisState = setpoints.this_sp_state || "\u2014";
    var nextFrom = setpoints.next_sp_from || null;
    var nextState = setpoints.next_sp_state || "\u2014";
    var modeValue = stateStatus.mode || "FollowSchedule";
    var untilValue = stateStatus.until || null;
    var tempAvailable = tempStatus.is_available !== false;
    var activeUntil = this._scheduledUntil || untilValue;
    var isAutoMode = operationMode === "auto" && String(modeValue).toLowerCase() === "followschedule" && !activeUntil;
    var entityState = String(entity.state || "").toLowerCase();
    var rawStateValue;
    if (entityState === "on" || entityState === "off") {
      rawStateValue = entityState;
    } else if (isAutoMode) {
      rawStateValue = thisState || stateStatus.state || "unknown";
    } else {
      rawStateValue = stateStatus.state || thisState || "unknown";
    }
    var stateValue = String(rawStateValue).toLowerCase();
    var stateLabel = "Off";
    if (stateValue === "on") {
      stateLabel = "On (" + (isAutoMode ? "Auto" : "Override") + ")";
    } else if (stateValue === "off") {
      stateLabel = "Off (" + (isAutoMode ? "Auto" : "Override") + ")";
    }
    var isBusy = this._loading ? "true" : "false";
    var stateColor = this._stateColor(stateValue);
    var loadingHtml = this._loading
      ? '<div class="loading-overlay"><div class="spinner"></div></div>'
      : "";

    var buttonsHtml = operationList
      .map(
        function (mode) {
          var normalized = String(mode).toLowerCase();
          var selected = normalized === effectiveOperationMode;
          var className = "mode-btn" + (selected ? " selected" : "");
          var label = normalized === "auto" ? "Auto" : normalized === "on" ? "On" : normalized === "off" ? "Off" : normalized;
          return (
            '<button class="' +
            className +
            '" data-mode="' +
            this._escapeHtml(normalized) +
            '"' +
            (this._loading ? " disabled" : "") +
            ">" +
            this._escapeHtml(label) +
            "</button>"
          );
        }.bind(this)
      )
      .join("");

    var durationHtml = [
      '<div class="duration-wrap">',
      '<div class="duration-label">Override duration</div>',
      '<div class="dur-row">',
      '<button class="dur-btn' + (this._durationMins === 30 ? " selected" : "") + '" data-mins="30">30m</button>',
      '<button class="dur-btn' + (this._durationMins === 60 ? " selected" : "") + '" data-mins="60">1h</button>',
      '<button class="dur-btn' + (this._durationMins === 120 ? " selected" : "") + '" data-mins="120">2h</button>',
      '<button class="dur-btn' + (this._durationMins === 240 ? " selected" : "") + '" data-mins="240">4h</button>',
      '<button class="dur-btn custom-toggle" id="custom-dur-btn">' + (this._showCustomDuration ? "Hide custom" : "Custom") + "</button>",
      "</div>",
      this._showCustomDuration
        ? '<div class="custom-duration">' +
          '<select id="custom-hours">' + this._buildHoursOptions() + "</select>" +
          '<span class="custom-duration-label">hrs</span>' +
          '<select id="custom-mins">' + this._buildMinsOptions() + "</select>" +
          '<span class="custom-duration-label">mins</span>' +
          "</div>"
        : "",
      effectiveOperationMode !== "auto"
        ? '<div class="duration-hint">On/Off will return to Auto at around ' + this._escapeHtml(this._durationToEndTime(this._durationMins)) + ".</div>"
        : "",
      "</div>",
    ].join("");

    var applyControls = "";
    if (this._dirty) {
      applyControls = [
        '<div class="actions">',
        '<button class="action-btn apply" id="apply-btn"' + (this._loading ? " disabled" : "") + ">Apply</button>",
        '<button class="action-btn discard" id="discard-btn"' + (this._loading ? " disabled" : "") + ">Discard</button>",
        "</div>",
      ].join("");
    }

    var faultsHtml = "";
    if (activeFaults.length > 0) {
      var faultLabels = activeFaults
        .map(
          function (fault) {
            return this._escapeHtml((fault && (fault.faultType || fault.fault_type)) || "Fault");
          }.bind(this)
        )
        .join(", ");
      faultsHtml = '<div class="faults">Faults: ' + faultLabels + "</div>";
    }

    this.shadowRoot.innerHTML = [
      "<style>",
      ":host { display:block; }",
      "ha-card { border-radius:12px; overflow:hidden; position:relative; }",
      ".wrap { padding: 14px 16px 16px; font-family: var(--paper-font-body1_-_font-family); }",
      ".loading-overlay { position:absolute; top:0; left:0; right:0; bottom:0; background:rgba(255,255,255,0.7); display:flex; align-items:center; justify-content:center; z-index:10; border-radius:var(--ha-card-border-radius, 12px); }",
      "@keyframes spin { 0% { transform:rotate(0deg); } 100% { transform:rotate(360deg); } }",
      ".spinner { width:36px; height:36px; border:3px solid rgba(0,0,0,0.12); border-top-color:#6ca4fc; border-radius:50%; animation:spin 0.8s linear infinite; }",
      ".head { display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:10px; }",
      ".name { font-size: 1.02rem; font-weight: 600; color: var(--primary-text-color); }",
      ".state { font-size: 0.86rem; font-weight: 600; color: " + stateColor + "; display:flex; align-items:center; justify-content:flex-end; }",
      ".state-text { display:inline-block; }",
      ".state-icon { --mdc-icon-size: 44px; width:44px; height:44px; margin-left:6px; color: " + stateColor + "; flex:0 0 auto; }",
      ".temp { font-size: 1.8rem; font-weight: 700; line-height:1.1; margin: 6px 0 10px; color: var(--primary-text-color); }",
      ".unit { font-size: 0.9rem; opacity: 0.8; margin-left:2px; }",
      ".meta { display:grid; grid-template-columns: 1fr 1fr; gap:10px; margin-bottom: 12px; }",
      ".box { background: rgba(127,127,127,0.08); border-radius:10px; padding:8px 10px; }",
      ".k { font-size:0.76rem; opacity:0.75; margin-bottom:2px; }",
      ".v { font-size:0.9rem; font-weight:600; }",
      ".mode-row { display:flex; gap:8px; margin-top: 4px; flex-wrap:wrap; }",
      ".mode-btn { border:1px solid rgba(127,127,127,0.35); background:transparent; border-radius:999px; padding:7px 12px; font-size:0.85rem; cursor:pointer; }",
      ".mode-btn.selected { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color); }",
      ".mode-btn:disabled { opacity:0.55; cursor:not-allowed; }",
      ".duration-wrap { margin-top: 10px; }",
      ".duration-label { font-size:0.78rem; opacity:0.8; margin-bottom:6px; }",
      ".dur-row { display:flex; flex-wrap:wrap; gap:8px; }",
      ".dur-btn { border:1px solid rgba(127,127,127,0.35); background:transparent; border-radius:999px; padding:6px 10px; font-size:0.78rem; cursor:pointer; }",
      ".dur-btn.selected { background: rgba(127,127,127,0.22); font-weight:600; }",
      ".custom-toggle { margin-left: auto; }",
      ".custom-duration { display:flex; align-items:center; gap:6px; margin-top:8px; }",
      ".custom-duration select { padding:6px 8px; border:1px solid rgba(127,127,127,0.35); border-radius:8px; font-size:0.8rem; background:transparent; color:inherit; font-family:inherit; cursor:pointer; }",
      ".custom-duration select:focus { outline:none; border-color:var(--primary-color); }",
      ".custom-duration-label { font-size:0.78rem; opacity:0.85; }",
      ".duration-hint { font-size:0.74rem; opacity:0.75; margin-top:6px; }",
      ".actions { display:flex; gap:8px; margin-top:10px; }",
      ".action-btn { border:1px solid rgba(127,127,127,0.35); background:transparent; border-radius:10px; padding:7px 12px; font-size:0.82rem; cursor:pointer; }",
      ".action-btn.apply { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color); }",
      ".action-btn:disabled { opacity:0.55; cursor:not-allowed; }",
      ".override { font-size:0.8rem; color: var(--secondary-text-color); margin-top:8px; }",
      ".faults { margin-top: 10px; color: #c62828; font-size: 0.82rem; }",
      "</style>",
      '<ha-card aria-busy="' + isBusy + '">',
      loadingHtml,
      '<div class="wrap">',
      '<div class="head">',
      '<div class="name">' + this._escapeHtml(friendlyName) + "</div>",
      '<div class="state"><span class="state-text">' + this._escapeHtml(stateLabel) + '</span><ha-icon class="state-icon" icon="mdi:water-boiler"></ha-icon></div>',
      "</div>",
      '<div class="temp">' + this._escapeHtml(currentTempStr) + '<span class="unit">\u00B0C</span></div>',
      '<div class="meta">',
      '<div class="box"><div class="k">Mode</div><div class="v">' + this._escapeHtml(String(modeValue)) + "</div></div>",
      '<div class="box"><div class="k">Sensor</div><div class="v">' + (tempAvailable ? "Available" : "Unavailable") + "</div></div>",
      '<div class="box"><div class="k">Now</div><div class="v">' + this._escapeHtml(String(thisState)) + " since " + this._escapeHtml(this._formatTime(thisFrom)) + "</div></div>",
      '<div class="box"><div class="k">Next</div><div class="v">' + this._escapeHtml(String(nextState)) + " at " + this._escapeHtml(this._formatTime(nextFrom)) + "</div></div>",
      "</div>",
      durationHtml,
      '<div class="mode-row">' + buttonsHtml + "</div>",
      applyControls,
      faultsHtml,
      "</div>",
      "</ha-card>",
    ].join("\n");

    var self = this;
    var modeButtons = this.shadowRoot.querySelectorAll(".mode-btn[data-mode]");
    for (var i = 0; i < modeButtons.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          self._setDraftMode(btn.getAttribute("data-mode"));
        });
      })(modeButtons[i]);
    }

    var applyBtn = this.shadowRoot.getElementById("apply-btn");
    var discardBtn = this.shadowRoot.getElementById("discard-btn");
    if (applyBtn) applyBtn.addEventListener("click", function () { self._applyDraftChanges(); });
    if (discardBtn) discardBtn.addEventListener("click", function () {
      self._clearDraft();
      self._render();
    });

    var customDurBtn = this.shadowRoot.getElementById("custom-dur-btn");
    var customHoursEl = this.shadowRoot.getElementById("custom-hours");
    var customMinsEl = this.shadowRoot.getElementById("custom-mins");
    if (customDurBtn) customDurBtn.addEventListener("click", function () { self._toggleCustomDuration(); });
    if (customHoursEl) customHoursEl.addEventListener("change", function (e) { self._handleCustomHours(e.target.value); });
    if (customMinsEl) customMinsEl.addEventListener("change", function (e) { self._handleCustomMins(e.target.value); });

    var durBtns = this.shadowRoot.querySelectorAll(".dur-btn[data-mins]");
    for (var d = 0; d < durBtns.length; d++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          self._setDuration(parseInt(btn.getAttribute("data-mins"), 10));
        });
      })(durBtns[d]);
    }
  }

  getCardSize() {
    return 3;
  }
}

if (!customElements.get("evohome-hot-water-card")) {
  customElements.define("evohome-hot-water-card", EvohomeHotWaterCard);
}

const EVOHOME_HISTORY_WINDOW = 24 * 60 * 60 * 1000;
const EVOHOME_HISTORY_REFRESH = 5 * 60 * 1000;
const EVOHOME_HISTORY_COLORS = [
  "#1b9cec", "#e76f00", "#20a475", "#a366e8", "#e35276", "#9d8500", "#00a4ac", "#bc614a",
];

function evohomeTemperaturePoints(records, start, end, sensor, sensorUnit, chartUnit) {
  const points = [];
  for (const record of records) {
    const time = typeof record.lu === "number" ? record.lu * 1000 : Date.parse(record.last_updated);
    if (!Number.isFinite(time) || time > end) continue;

    const attributes = record.a ?? record.attributes;
    const state = record.s ?? record.state;
    const value = sensor ? state : attributes?.current_temperature;
    let temperature = typeof value === "number" || (typeof value === "string" && value.trim())
      ? Number(value) : NaN;
    const unit = sensor ? attributes?.unit_of_measurement ?? sensorUnit ?? chartUnit : chartUnit;
    if (unit !== chartUnit) {
      if (unit === "\u00B0F") temperature = (temperature - 32) * 5 / 9;
      else if (unit === "K") temperature -= 273.15;
      else if (unit !== "\u00B0C") temperature = NaN;
      if (chartUnit === "\u00B0F") temperature = temperature * 9 / 5 + 32;
    }
    points.push([time, Number.isFinite(temperature) && state !== "unknown" && state !== "unavailable"
      ? temperature : null]);
  }
  points.sort((a, b) => a[0] - b[0]);
  // Keep only the most recent carry-in value if the server returns older timestamps.
  const firstAfterStart = points.findIndex(([time]) => time > start);
  const visible = points.slice(firstAfterStart === -1 ? -1 : Math.max(0, firstAfterStart - 1));
  if (visible.length) visible[0][0] = Math.max(start, visible[0][0]);
  return visible;
}

class EvohomeTemperatureHistoryCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  static getStubConfig() {
    return { entities: ["climate.living_room"] };
  }

  setConfig(config) {
    if (!Array.isArray(config.entities) || !config.entities.length ||
        !config.entities.every(entity => typeof entity === "string" && /^(?:sensor|climate)\.[a-z0-9_]+$/.test(entity))) {
      throw new Error("entities must list one or more temperature sensors (sensor.xxx) or room climate entities (climate.xxx)");
    }
    this._entities = [...new Set(config.entities)];
    this._history = null;
    this._request = null;
    this._error = false;
    this._render();
    this._refresh();
  }

  set hass(hass) {
    const canFetch = this._hass?.callWS;
    this._hass = hass;
    if (!canFetch) this._refresh();
  }

  connectedCallback() {
    this._refresh();
    this._timer = setInterval(() => this._refresh(), EVOHOME_HISTORY_REFRESH);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    this._request = null;
  }

  async _refresh() {
    if (!this.isConnected || !this._entities || !this._hass?.callWS || this._request) return;
    const request = this._request = {};
    const end = Date.now();
    const start = end - EVOHOME_HISTORY_WINDOW;
    try {
      const history = await this._hass.callWS({
        type: "history/history_during_period",
        start_time: new Date(start).toISOString(),
        end_time: new Date(end).toISOString(),
        entity_ids: this._entities,
        include_start_time_state: true,
        // A temperature change need not change the climate entity's HVAC state.
        significant_changes_only: false,
        minimal_response: false,
        no_attributes: false,
      });
      if (this._request !== request) return;
      if (!history || typeof history !== "object" || Array.isArray(history)) {
        throw new Error("Unexpected Home Assistant history response");
      }
      this._history = { start, end, history };
      this._error = false;
    } catch (error) {
      if (this._request !== request) return;
      this._error = true;
      console.error("Evohome: could not load room temperature history", error);
    }
    this._request = null;
    this._render();
  }

  _chart(series, start, end, unit) {
    let min = Infinity;
    let max = -Infinity;
    for (const { points } of series) {
      for (const [, value] of points) {
        if (value === null) continue;
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    const step = Math.max(0.5, Math.ceil((max - min) / 2.5) / 2);
    const lowTick = Math.floor(min / step) - 1;
    const highTick = Math.ceil(max / step) + 1;
    const low = lowTick * step;
    const high = highTick * step;
    const left = 44, right = 412, top = 14, bottom = 164;
    const x = time => (left + (time - start) / (end - start) * (right - left)).toFixed(2);
    const y = value => (bottom - (value - low) / (high - low) * (bottom - top)).toFixed(2);
    const timeFormat = new Intl.DateTimeFormat(undefined, {
      hour: "numeric", minute: "2-digit", timeZone: this._hass.config?.time_zone,
    });

    const ticks = [];
    for (let i = 0; i <= highTick - lowTick; i++) {
      const value = (lowTick + i) * step;
      ticks.push(`<path class="grid" d="M${left},${y(value)}H${right}"/>
        <text x="${left - 6}" y="${y(value)}" text-anchor="end" dominant-baseline="middle">${value}</text>`);
    }
    for (let i = 0; i <= 4; i++) {
      const time = start + (end - start) * i / 4;
      ticks.push(`<text x="${x(time)}" y="${bottom + 21}" text-anchor="middle">${timeFormat.format(time)}</text>`);
    }
    const lines = series.map(({ color, points }, index) => {
      let previous = null;
      const path = [];
      for (const [time, value] of points) {
        if (value === previous) continue;
        if (previous !== null) path.push(`H${x(time)}`);
        if (value !== null) path.push(previous === null ? `M${x(time)},${y(value)}` : `V${y(value)}`);
        previous = value;
      }
      if (previous !== null) path.push(`H${x(end)}`);
      return path.length ? `<path class="series" data-room="${index}" stroke="${color}" d="${path.join(" ")}"/>` : "";
    });
    return `<svg viewBox="0 0 456 192" role="img" aria-label="Room temperatures over the last 24 hours">
      <text x="10" y="12">${unit}</text>${ticks.join("")}${lines.join("")}
    </svg>`;
  }

  _render() {
    const unit = this._hass?.config?.unit_system?.temperature === "\u00B0F" ? "\u00B0F" : "\u00B0C";
    const series = this._history ? this._entities.map((entity, index) => {
      const { history, start, end } = this._history;
      const sensor = entity.startsWith("sensor.");
      const sensorUnit = sensor ? this._hass.states[entity]?.attributes?.unit_of_measurement : undefined;
      const points = evohomeTemperaturePoints(history[entity] ?? [], start, end, sensor, sensorUnit, unit);
      return {
        entity, points, available: points.some(([, value]) => value !== null),
        color: EVOHOME_HISTORY_COLORS[index] ?? `hsl(${Math.round(index * 137.508) % 360}, 70%, 48%)`,
      };
    }) : [];
    const hasData = series.some(room => room.available);
    const message = this._error
      ? (hasData ? "Could not refresh temperature history. Showing the last loaded data."
        : "Could not load temperature history from Home Assistant. Check that History and Recorder are enabled.")
      : !this._history ? "Loading temperature history\u2026"
        : !hasData ? "No room temperatures recorded in the last 24 hours." : "";
    this.shadowRoot.innerHTML = `
      <style>
        ha-card { display: block; padding: 16px; }
        h2 { font-size: 16px; margin: 0 0 8px; }
        p { color: var(--secondary-text-color); margin: 8px 0; }
        svg { display: block; width: 100%; }
        svg text { fill: var(--secondary-text-color, #666); font-size: 12px; }
        .grid { stroke: var(--divider-color, #ddd); }
        .series { fill: none; stroke-width: 2; stroke-linecap: round; vector-effect: non-scaling-stroke; }
        ul { display: flex; flex-wrap: wrap; gap: 6px 16px; list-style: none; margin: 8px 0 0; padding: 0; }
        li { display: flex; align-items: center; gap: 6px; font-size: 13px; }
        li span { width: 14px; height: 3px; border-radius: 2px; flex: none; }
        .missing { color: var(--secondary-text-color); }
      </style>
      <ha-card>
        <h2>Room temperatures &middot; Last 24 hours</h2>
        ${message ? `<p role="status">${message}</p>` : ""}
        ${hasData ? this._chart(series, this._history.start, this._history.end, unit) : ""}
        ${series.length ? '<ul aria-label="Rooms"></ul>' : ""}
      </ha-card>`;

    const legend = this.shadowRoot.querySelector("ul");
    for (const { entity, available, color } of series) {
      const room = document.createElement("li");
      const swatch = document.createElement("span");
      const name = this._hass.states[entity]?.attributes?.friendly_name ?? entity;
      if (available) swatch.style.backgroundColor = color;
      else room.className = "missing";
      room.append(swatch, available ? name : `${name} (no data)`);
      legend.append(room);
    }
  }

  getCardSize() {
    return 4;
  }
}

if (!customElements.get("evohome-temperature-history-card")) {
  customElements.define("evohome-temperature-history-card", EvohomeTemperatureHistoryCard);
}

window.customCards = window.customCards || [];
window.customCards.push({
  type: "evohome-zone-card",
  name: "Evohome Zone Card",
  description: "Custom card for Honeywell Evohome heating zones with override controls.",
});
window.customCards.push({
  type: "evohome-hot-water-card",
  name: "Evohome Hot Water Card",
  description: "Custom card for Honeywell Evohome domestic hot water control and schedule status.",
});
window.customCards.push({
  type: "evohome-temperature-history-card",
  name: "Evohome Temperature History Card",
  description: "One chart of recorded temperatures across Evohome rooms for the last 24 hours.",
});
