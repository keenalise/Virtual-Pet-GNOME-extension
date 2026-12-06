/* Desktop Dog — a cute, stationary pixel-art puppy for GNOME Shell 46.
 *
 * The dog sits quietly on the desktop. It blinks, wags its tail and breathes
 * on its own, but NEVER walks, jumps or wanders around. It reacts only when
 * you interact with it (click, double-click, drag, right-click, pet, feed…).
 *
 * Architecture, in short:
 *   - A single St.Widget "container" holds an St.Icon (the current pose) plus a
 *     small St.Label used for floating effects (hearts / zzz).
 *   - The container is added to the Shell chrome (Main.layoutManager.addChrome)
 *     so it floats above normal windows. Only the dog's own box is part of the
 *     input region, so clicks elsewhere still reach your windows.
 *   - Poses are separate SVG sprites swapped via St.Icon.gicon. Motion (bounce,
 *     breathing, wiggle) uses Clutter property transitions (actor.ease).
 *   - All timers, transitions and signals are tracked and torn down in disable().
 */

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

const DRAG_THRESHOLD = 6;        // px of movement before a press becomes a drag
const DOUBLE_CLICK_MS = 260;     // single-click reaction waits this long for a 2nd click
const MARGIN = 24;               // gap from the work-area edge for default placement
const CODING_GAP_MS = 5 * 60 * 1000; // detour longer than this starts a new session
const NIGHT_CHECK_MS = 60 * 1000;    // how often the bedtime schedule is checked
const NIGHT_SNOOZE_MS = 10 * 60 * 1000; // waking the pet at night buys it this long

// Bundled cues, with a system-theme fallback if a file is ever missing.
const SOUND_FILES = {bark: 'bark.wav', munch: 'munch.wav', yawn: 'yawn.wav'};
const SOUND_THEME = {bark: 'message-new-instant', munch: 'complete', yawn: 'bell'};

// Browsers append their own name to every window title; strip it so a site
// keyword like "google" doesn't match every Chrome window ever opened.
const BROWSER_SUFFIXES = [
    ' - brave', ' - google chrome', ' - chromium', ' - vivaldi',
    ' - microsoft edge', ' - opera', ' \u2014 mozilla firefox',
    ' - mozilla firefox', ' - zen browser',
];

class DogManager {
    constructor(extension) {
        this._ext = extension;
        this._settings = extension.getSettings();
        this._path = extension.path;

        this._gicons = {};         // pose name -> Gio.FileIcon (cached)
        this._timeouts = new Set();
        this._settingsIds = [];
        this._state = 'idle';      // idle | happy | playing | eating | petted | sleeping
        this._onStage = false;

        this._idleTimer = 0;
        this._transientTimer = 0;
        this._singleClickTimer = 0;
        this._lastClickTime = 0;
        this._sleepZTimer = 0;
        this._grab = null;
        this._dragEventId = 0;
        this._drag = null;
        this._destroyed = false;

        // --- activity awareness ---
        this._musicPlaying = false;
        this._mprisPropsSubId = 0;
        this._nameOwnerSubId = 0;
        this._mprisRescanTimer = 0;
        this._focusAppId = 0;
        this._activity = 'other';
        this._activitySince = 0;
        this._codingSince = 0;
        this._lastCodingSeen = 0;
        this._greeted = false;
        this._moodTimer = 0;
        this._noteTimer = 0;
        this._gaitTimer = 0;
        this._vibing = false;
        this._studying = false;
        this._coding = false;
        this._annoyed = false;
        this._titleId = 0;
        this._titleWindow = null;
        this._idleMonitor = null;
        this._idleWatchId = 0;
        this._activeWatchId = 0;

        // --- bedtime schedule ---
        this._nightTimer = 0;
        this._nightSnoozeUntil = 0;
        this._autoSlept = false;
    }

    // ---- lifecycle -------------------------------------------------------

    build() {
        const size = this._size();

        this._icon = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._icon.set_size(size, size);
        this._icon.set_pivot_point(0.5, 1.0); // scale/rotate from the feet

        // One St.Icon per pose, toggled by visibility. Swapping `gicon` on a
        // single icon forever leaks closure notifiers (GLib warning).
        this._poseIcons = {};
        for (const pose of ['dog-idle', 'dog-blink', 'dog-wag', 'dog-happy',
            'dog-petted', 'dog-eating', 'dog-playing', 'dog-sleep',
            'dog-angry', 'dog-sad', 'dog-excited', 'dog-vibing', 'dog-chew', 'dog-reading', 'dog-coding',
            'dog-kick', 'dog-run', 'dog-stand', 'dog-annoyed']) {
            const poseIcon = new St.Icon({
                gicon: this._gicon(pose),
                icon_size: size,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                visible: pose === 'dog-idle',
            });
            this._poseIcons[pose] = poseIcon;
            this._icon.add_child(poseIcon);
        }

        // the toy ball is its own actor so it can actually be kicked around
        this._ball = new St.Icon({
            gicon: this._gicon('ball'),
            icon_size: this._ballSize(),
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.END,
            visible: false,
        });
        this._ball.set_pivot_point(0.5, 0.5);

        // the treat is its own actor too, so it can be lifted to the mouth
        this._treat = new St.Icon({
            gicon: this._gicon('treat'),
            icon_size: this._treatSize(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            visible: false,
        });
        this._treat.set_pivot_point(0.5, 0.5);

        this._fx = new St.Label({
            style_class: 'desktop-dog-fx',
            text: '',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            x_expand: true,
        });
        this._fx.set_pivot_point(0.5, 0.5);
        this._fx.visible = false;

        // name tag, shown while the pointer is over the pet
        this._nameplate = new St.Label({
            style_class: 'desktop-dog-nameplate',
            text: this._petName(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            x_expand: true,
        });
        this._nameplate.visible = false;

        this._container = new St.Widget({
            reactive: true,
            track_hover: true,
            style_class: 'desktop-dog',
            layout_manager: new Clutter.BinLayout(),
        });
        this._container.set_size(size, size);
        this._container.add_child(this._icon);
        this._container.add_child(this._ball);
        this._container.add_child(this._treat);
        this._container.add_child(this._fx);
        this._container.add_child(this._nameplate);

        this._pressId = this._container.connect('button-press-event',
            this._onPress.bind(this));
        this._hoverId = this._container.connect('notify::hover',
            () => this._syncNameplate());

        this._createMenu();

        // Enabling the extension must always show the pet: never start in an
        // invisible state the user can only escape from a terminal.
        if (!this._settings.get_boolean('show-dog'))
            this._settings.set_boolean('show-dog', true);

        // place the dog
        let x = this._settings.get_int('pos-x');
        let y = this._settings.get_int('pos-y');
        if (x < 0 || y < 0)
            [x, y] = this._defaultPosition();
        [x, y] = this._clamp(x, y);
        this._container.set_position(x, y);

        this._setVisible(this._settings.get_boolean('show-dog'));

        // react to live settings changes
        const watch = (key, fn) =>
            this._settingsIds.push(this._settings.connect(`changed::${key}`, fn));
        watch('dog-size', () => this._applySize());
        watch('show-dog', () => this._setVisible(this._settings.get_boolean('show-dog')));
        watch('enable-animations', () => this._applyAnimationSettings());
        watch('idle-breathing', () => this._applyAnimationSettings());
        watch('animation-frequency', () => this._applyAnimationSettings());
        watch('reset-position', () => {
            if (this._settings.get_boolean('reset-position')) {
                this._resetPosition();
                this._settings.set_boolean('reset-position', false);
            }
        });
        watch('pet-name', () => {
            this._syncNameplate();
            this._updateMenuLabels();
        });
        watch('show-in-fullscreen', () => this._readdChrome());
        watch('idle-irritation', () => this._startIdleWatch());
        watch('idle-minutes', () => this._startIdleWatch());
        watch('study-sites', () => this._onFocusChanged());
        watch('fun-sites', () => this._onFocusChanged());
        watch('night-sleep', () => this._startNightWatch());
        watch('night-start', () => this._startNightWatch());
        watch('night-end', () => this._startNightWatch());
        watch('activity-reactions', () => this._applyActivitySettings());
        watch('react-to-music', () => this._applyActivitySettings());
        watch('react-to-apps', () => this._applyActivitySettings());

        this._monitorsId = Main.layoutManager.connect('monitors-changed',
            () => this._onMonitorsChanged());

        // initial state
        if (this._settings.get_boolean('is-sleeping'))
            this._enterSleep(false);
        else
            this._rest();

        this._applyActivitySettings();
        this._startNightWatch();
        this._startIdleWatch();
    }

    destroy() {
        this._destroyed = true;

        // activity awareness + bedtime
        this._stopActivityEngine();
        this._stopNightWatch();
        this._stopIdleWatch();
        this._watchTitle(null);

        // timers
        this._clearIdleTimer();
        this._cancelTransient();
        this._stopSleepZ();
        this._stopRunGait();
        if (this._singleClickTimer) {
            GLib.Source.remove(this._singleClickTimer);
            this._singleClickTimer = 0;
        }
        for (const id of this._timeouts)
            GLib.Source.remove(id);
        this._timeouts.clear();

        // drag / grab
        this._endDrag();

        // signals
        for (const id of this._settingsIds)
            this._settings.disconnect(id);
        this._settingsIds = [];
        if (this._monitorsId) {
            Main.layoutManager.disconnect(this._monitorsId);
            this._monitorsId = 0;
        }
        if (this._pressId && this._container) {
            this._container.disconnect(this._pressId);
            this._pressId = 0;
        }
        if (this._hoverId && this._container) {
            this._container.disconnect(this._hoverId);
            this._hoverId = 0;
        }

        // menu
        if (this._menu) {
            this._menu.destroy();
            this._menu = null;
        }
        this._menuManager = null;

        // actors
        if (this._container) {
            this._container.remove_all_transitions();
            if (this._icon)
                this._icon.remove_all_transitions();
            if (this._onStage) {
                Main.layoutManager.removeChrome(this._container);
                this._onStage = false;
            }
            this._container.destroy();
            this._container = null;
        }
        this._icon = null;
        this._poseIcons = null;
        this._fx = null;
        this._nameplate = null;
        this._ball = null;
        this._treat = null;
        this._settings = null;
    }

    // ---- assets & helpers ------------------------------------------------

    _gicon(pose) {
        if (!this._gicons[pose]) {
            const file = Gio.File.new_for_path(
                GLib.build_filenamev([this._path, 'assets', `${pose}.svg`]));
            this._gicons[pose] = new Gio.FileIcon({file});
        }
        return this._gicons[pose];
    }

    _setIcon(pose) {
        if (!this._icon || !this._poseIcons)
            return;
        for (const [name, poseIcon] of Object.entries(this._poseIcons))
            poseIcon.visible = name === pose;
    }

    _size() {
        return this._settings.get_int('dog-size');
    }

    _animationsOn() {
        return this._settings.get_boolean('enable-animations');
    }

    _addTimeout(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timeouts.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(id);
        return id;
    }

    // ---- positioning -----------------------------------------------------

    _defaultPosition() {
        const size = this._size();
        const idx = Main.layoutManager.primaryIndex;
        const wa = Main.layoutManager.getWorkAreaForMonitor(idx);
        const corner = this._settings.get_string('initial-position');
        let x, y;
        switch (corner) {
        case 'bottom-left':
            x = wa.x + MARGIN; y = wa.y + wa.height - size - MARGIN; break;
        case 'top-right':
            x = wa.x + wa.width - size - MARGIN; y = wa.y + MARGIN; break;
        case 'top-left':
            x = wa.x + MARGIN; y = wa.y + MARGIN; break;
        case 'center':
            x = wa.x + (wa.width - size) / 2; y = wa.y + (wa.height - size) / 2; break;
        case 'bottom-right':
        default:
            x = wa.x + wa.width - size - MARGIN; y = wa.y + wa.height - size - MARGIN; break;
        }
        return [Math.round(x), Math.round(y)];
    }

    // Clamp to the union of every monitor so the pet can be dropped anywhere
    // on screen (including over the top bar), while never going fully off-screen.
    _clamp(x, y) {
        const size = this._size();
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const m of Main.layoutManager.monitors) {
            minX = Math.min(minX, m.x);
            minY = Math.min(minY, m.y);
            maxX = Math.max(maxX, m.x + m.width);
            maxY = Math.max(maxY, m.y + m.height);
        }
        if (!isFinite(minX)) {
            const pm = Main.layoutManager.primaryMonitor;
            minX = pm.x; minY = pm.y;
            maxX = pm.x + pm.width; maxY = pm.y + pm.height;
        }
        const nx = Math.max(minX, Math.min(maxX - size, x));
        const ny = Math.max(minY, Math.min(maxY - size, y));
        return [Math.round(nx), Math.round(ny)];
    }

    _savePosition() {
        if (!this._container)
            return;
        this._settings.set_int('pos-x', this._container.x);
        this._settings.set_int('pos-y', this._container.y);
    }

    _resetPosition() {
        const [x, y] = this._defaultPosition();
        this._settings.set_int('pos-x', x);
        this._settings.set_int('pos-y', y);
        if (this._container)
            this._container.set_position(x, y);
    }

    _onMonitorsChanged() {
        if (!this._container)
            return;
        const [x, y] = this._clamp(this._container.x, this._container.y);
        this._container.set_position(x, y);
    }

    _ballSize() {
        return Math.max(10, Math.round(this._size() * 0.26));
    }

    _treatSize() {
        return Math.max(10, Math.round(this._size() * 0.30));
    }

    _hideTreat() {
        if (!this._treat)
            return;
        this._treat.remove_all_transitions();
        this._treat.hide();
        this._treat.translation_x = 0;
        this._treat.translation_y = 0;
        this._treat.scale_x = 1;
        this._treat.scale_y = 1;
    }

    _hideBall() {
        if (!this._ball)
            return;
        this._ball.remove_all_transitions();
        this._ball.hide();
        this._ball.translation_x = 0;
        this._ball.translation_y = 0;
        this._ball.rotation_angle_z = 0;
    }

    _applySize() {
        if (!this._container)
            return;
        const size = this._size();
        this._icon.set_size(size, size);
        for (const poseIcon of Object.values(this._poseIcons))
            poseIcon.icon_size = size;
        if (this._ball)
            this._ball.icon_size = this._ballSize();
        if (this._treat)
            this._treat.icon_size = this._treatSize();
        this._container.set_size(size, size);
        const [x, y] = this._clamp(this._container.x, this._container.y);
        this._container.set_position(x, y);
    }

    // trackFullscreen hides the pet over fullscreen windows; turning the
    // preference on keeps it visible there instead.
    _chromeParams() {
        return {
            affectsInputRegion: true,
            affectsStruts: false,
            trackFullscreen: !this._settings.get_boolean('show-in-fullscreen'),
        };
    }

    _readdChrome() {
        if (!this._container || !this._onStage)
            return;
        const [x, y] = [this._container.x, this._container.y];
        Main.layoutManager.removeChrome(this._container);
        Main.layoutManager.addChrome(this._container, this._chromeParams());
        this._container.set_position(x, y);
    }

    _setVisible(show) {
        if (!this._container)
            return;
        if (show) {
            if (!this._onStage) {
                Main.layoutManager.addChrome(this._container,
                    this._chromeParams());
                this._onStage = true;
                const [x, y] = this._clamp(this._container.x, this._container.y);
                this._container.set_position(x, y);
            }
            this._container.show();
            this._applyAnimationSettings();
        } else {
            this._clearIdleTimer();
            this._clearMoodTimer();
            this._stopVibing(false);
            this._stopStudying(false);
            this._stopCoding(false);
            this._stopBreathing();
            this._container.hide();
        }
    }

    // ---- animation plumbing ---------------------------------------------

    _applyAnimationSettings() {
        if (!this._container || !this._container.visible)
            return;
        this._startBreathing();
        if (this._state === 'idle')
            this._scheduleIdle();
        else
            this._clearIdleTimer();
        if (!this._animationsOn()) {
            this._clearIdleTimer();
            this._clearMoodTimer();
            this._stopVibing(false);
            this._stopStudying(false);
            this._stopCoding(false);
            this._stopBreathing();
            return;
        }
        this._scheduleMoodBeat();
        this._syncActivityState();
    }

    _startBreathing() {
        if (!this._icon)
            return;
        this._stopBreathing();
        if (!this._container || !this._container.visible)
            return;
        if (!this._animationsOn() || !this._settings.get_boolean('idle-breathing'))
            return;
        if (this._state !== 'idle' && this._state !== 'sleeping' &&
            this._state !== 'studying' && this._state !== 'sulking' &&
            this._state !== 'coding')
            return;
        const slow = this._state === 'sleeping';
        this._icon.set_pivot_point(0.5, 1.0);
        this._icon.ease_property('scale-y', slow ? 1.05 : 1.03, {
            duration: slow ? 3200 : 2200,
            mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
            repeatCount: -1,
            autoReverse: true,
        });
    }

    _stopBreathing() {
        if (!this._icon)
            return;
        this._icon.remove_transition('scale-y');
        this._icon.scale_y = 1;
    }

    _resetIconTransforms() {
        if (!this._icon)
            return;
        this._icon.remove_all_transitions();
        this._icon.scale_x = 1;
        this._icon.scale_y = 1;
        this._icon.translation_x = 0;
        this._icon.translation_y = 0;
        this._icon.rotation_angle_z = 0;
    }

    // ---- idle behaviour --------------------------------------------------

    _clearIdleTimer() {
        if (this._idleTimer) {
            GLib.Source.remove(this._idleTimer);
            this._idleTimer = 0;
        }
    }

    _scheduleIdle() {
        this._clearIdleTimer();
        if (!this._animationsOn() || this._state !== 'idle' ||
            !this._container || !this._container.visible)
            return;
        const freq = this._settings.get_int('animation-frequency'); // 0..100
        const minMs = 2600, maxMs = 15000;
        const t = 1 - freq / 100;                       // 0 = often, 1 = rare
        let interval = minMs + (maxMs - minMs) * t;
        interval *= 0.7 + Math.random() * 0.6;          // jitter
        this._idleTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE,
            Math.round(interval), () => {
                this._idleTimer = 0;
                this._doIdleAction();
                this._scheduleIdle();
                return GLib.SOURCE_REMOVE;
            });
    }

    _doIdleAction() {
        if (this._state !== 'idle')
            return;
        if (Math.random() < 0.6)
            this._blink();
        else
            this._wagTail(2);
    }

    _blink() {
        if (this._state !== 'idle')
            return;
        this._setIcon('dog-blink');
        this._addTimeout(150, () => {
            if (this._state === 'idle')
                this._setIcon('dog-idle');
        });
    }

    _wagTail(times = 3) {
        if (this._state !== 'idle')
            return;
        let i = 0;
        const step = () => {
            if (this._state !== 'idle') {
                this._setIcon('dog-idle');
                return;
            }
            this._setIcon(i % 2 === 0 ? 'dog-wag' : 'dog-idle');
            i += 1;
            if (i <= times * 2)
                this._addTimeout(180, step);
            else
                this._setIcon('dog-idle');
        };
        step();
    }

    // ---- state transitions ----------------------------------------------

    _rest() {
        this._cancelTransient();
        this._hideBall();
        this._hideTreat();
        this._stopVibing(false);
        this._stopStudying(false);
        this._stopCoding(false);
        this._resetIconTransforms();
        if (this._settings.get_boolean('is-sleeping')) {
            this._state = 'sleeping';
            this._setIcon('dog-sleep');
            this._startBreathing();
            this._startSleepZ();
            return;
        }
        if (this._shouldSulk()) {
            this._startSulking();
            return;
        }
        if (this._shouldVibe()) {
            this._startVibing();
            return;
        }
        if (this._shouldStudy()) {
            this._startStudying();
            return;
        }
        if (this._shouldCode()) {
            this._startCoding();
            return;
        }
        this._state = 'idle';
        this._setIcon('dog-idle');
        this._startBreathing();
        this._scheduleIdle();
    }

    _cancelTransient() {
        if (this._transientTimer) {
            GLib.Source.remove(this._transientTimer);
            this._timeouts.delete(this._transientTimer);
            this._transientTimer = 0;
        }
    }

    _enterTransient(state, pose, duration) {
        this._cancelTransient();
        this._hideBall();
        this._hideTreat();
        this._clearIdleTimer();
        this._stopSleepZ();
        this._stopVibing(false);
        this._stopStudying(false);
        this._stopCoding(false);
        this._stopBreathing();
        this._resetIconTransforms();
        this._state = state;
        this._setIcon(pose);
        this._transientTimer = this._addTimeout(duration, () => {
            this._transientTimer = 0;
            this._rest();
        });
    }

    _enterSleep(playEffect = true) {
        this._settings.set_boolean('is-sleeping', true);
        this._cancelTransient();
        this._clearIdleTimer();
        this._resetIconTransforms();
        this._state = 'sleeping';
        this._setIcon('dog-sleep');
        this._startBreathing();
        this._startSleepZ();
        if (playEffect) {
            this._popEffect('z');
            this._playSound('yawn');
        }
        this._updateMenuLabels();
    }

    _wake(manual = true) {
        this._stopSleepZ();
        if (manual) {
            this._autoSlept = false;
            // woken by hand during the night: let it stay up for a while
            if (this._isNightNow()) {
                this._nightSnoozeUntil =
                    GLib.get_monotonic_time() / 1000 + NIGHT_SNOOZE_MS;
            }
        }
        if (this._settings.get_boolean('is-sleeping'))
            this._settings.set_boolean('is-sleeping', false);
        if (this._state === 'sleeping') {
            this._resetIconTransforms();
            this._state = 'idle';
            this._setIcon('dog-idle');
            this._startBreathing();
            this._scheduleIdle();
        }
        this._updateMenuLabels();
    }

    _toggleSleep() {
        if (this._settings.get_boolean('is-sleeping'))
            this._wake();
        else
            this._enterSleep(true);
    }

    _startSleepZ() {
        this._stopSleepZ();
        this._sleepZTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 2800, () => {
            if (this._state !== 'sleeping') {
                this._sleepZTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            if (this._animationsOn())
                this._popEffect('z');
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopSleepZ() {
        if (this._sleepZTimer) {
            GLib.Source.remove(this._sleepZTimer);
            this._sleepZTimer = 0;
        }
    }

    // ---- reactions -------------------------------------------------------

    _reactHappy() {
        this._wake();
        this._enterTransient('happy', 'dog-happy', 1400);
        this._bounce();
        this._popEffect('♥');  // heart
        this._playSound('bark');
    }

    _reactPlay() {
        this._clearSingleClickTimer();
        this._lastClickTime = 0;
        this._wake();
        this._enterTransient('playing', 'dog-stand', 3400);
        this._playSound('bark');
        this._kickAndChase();
    }

    // Which way is there room to run? Kick toward the roomier side.
    _runDirection() {
        if (!this._container)
            return 1;
        const size = this._size();
        const mid = this._container.x + size / 2;
        let left = Infinity, right = -Infinity;
        for (const m of Main.layoutManager.monitors) {
            left = Math.min(left, m.x);
            right = Math.max(right, m.x + m.width);
        }
        if (!isFinite(left))
            return 1;
        return (mid - left) > (right - mid) ? -1 : 1;
    }

    // Stand up, boot the ball away, run after it, bring it back.
    _kickAndChase() {
        if (!this._ball || !this._icon || !this._animationsOn())
            return;
        const size = this._size();
        const dir = this._runDirection();
        const kickTo = dir * Math.round(size * 1.35);
        const chaseTo = dir * Math.round(size * 0.80);
        const lift = Math.round(size * 0.40);
        const playing = () => this._icon && this._ball &&
            this._state === 'playing';

        // face the way we are going
        this._icon.scale_x = dir;
        this._ball.remove_all_transitions();
        this._ball.translation_x = 0;
        this._ball.translation_y = 0;
        this._ball.rotation_angle_z = 0;
        this._ball.show();

        // 1. wind up, then the kick itself
        this._addTimeout(220, () => {
            if (!playing())
                return;
            this._setIcon('dog-kick');
            this._ball.ease({                       // ball arcs away
                translation_x: kickTo,
                translation_y: -lift,
                rotation_angle_z: dir * 360,
                duration: 300,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!playing())
                        return;
                    this._ball.ease({               // and drops
                        translation_y: 0,
                        rotation_angle_z: dir * 540,
                        duration: 220,
                        mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    });
                },
            });
        });

        // 2. chase it
        this._addTimeout(480, () => {
            if (!playing())
                return;
            this._startRunGait();
            this._icon.ease({
                translation_x: chaseTo,
                duration: 900,
                mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                onComplete: () => {
                    if (!playing())
                        return;
                    // 3. grab it and trot home together
                    this._ball.ease({
                        translation_x: 0,
                        rotation_angle_z: 0,
                        duration: 900,
                        mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                    });
                    this._icon.ease({
                        translation_x: 0,
                        duration: 900,
                        mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                        onComplete: () => {
                            this._stopRunGait();
                            if (!playing())
                                return;
                            this._icon.scale_x = 1;
                            this._setIcon('dog-happy');
                            this._popEffect('★');
                            this._bounce();
                        },
                    });
                },
            });
        });
    }

    // alternate run/stand frames so the chase reads as running
    _startRunGait() {
        this._stopRunGait();
        let flip = false;
        this._gaitTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 140, () => {
            if (this._destroyed || this._state !== 'playing') {
                this._gaitTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            flip = !flip;
            this._setIcon(flip ? 'dog-run' : 'dog-stand');
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopRunGait() {
        if (this._gaitTimer) {
            GLib.Source.remove(this._gaitTimer);
            this._gaitTimer = 0;
        }
    }

    // Feeding: the treat is lifted to the mouth and bitten away in stages,
    // the way a person eats something held in their hands.
    _reactFeed() {
        this._wake();
        this._enterTransient('eating', 'dog-idle', 3800);
        this._eatTreat();
    }

    _eatTreat() {
        if (!this._treat || !this._animationsOn()) {
            // animations off: just show the chewing pose briefly
            this._setIcon('dog-chew');
            this._playSound('munch');
            return;
        }
        const size = this._size();
        const toMouth = -Math.round(size * 0.46);
        const eating = () => this._treat && this._state === 'eating';

        this._treat.remove_all_transitions();
        this._treat.translation_x = 0;
        this._treat.translation_y = 0;
        this._treat.scale_x = 1;
        this._treat.scale_y = 1;
        this._treat.opacity = 255;
        this._treat.show();

        // 1. lift it up to the muzzle
        this._setIcon('dog-eating');
        this._treat.ease({
            translation_y: toMouth,
            duration: 520,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!eating())
                    return;
                this._bite(0);
            },
        });
    }

    // three bites: each one shrinks the treat and makes the pet chew
    _bite(n) {
        if (!this._treat || this._state !== 'eating')
            return;
        const scale = [0.66, 0.36, 0.0][n];
        this._playSound('munch');
        this._setIcon('dog-eating');
        this._treat.ease({
            scale_x: scale,
            scale_y: scale,
            opacity: scale === 0 ? 0 : 255,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._treat || this._state !== 'eating')
                    return;
                this._setIcon('dog-chew');
                this._chew(2);
                if (n < 2) {
                    this._addTimeout(520, () => this._bite(n + 1));
                } else {
                    this._hideTreat();
                    this._addTimeout(650, () => {
                        if (this._state !== 'eating')
                            return;
                        this._setIcon('dog-happy');
                        this._popEffect('♥');
                        this._bounce();
                    });
                }
            },
        });
    }

    _chew(times) {
        if (!this._animationsOn() || !this._icon)
            return;
        this._icon.set_pivot_point(0.5, 1.0);
        let i = 0;
        const step = () => {
            if (!this._icon || this._state !== 'eating')
                return;
            this._icon.ease({
                scale_y: i % 2 === 0 ? 0.95 : 1.0,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                onComplete: () => {
                    i += 1;
                    if (i <= times)
                        step();
                },
            });
        };
        step();
    }

    _reactPet() {
        this._wake();
        this._enterTransient('petted', 'dog-petted', 1900);
        this._wiggle(4);
        this._popEffect('♥');  // heart
        this._playSound('bark');
    }

    _bounce() {
        if (!this._animationsOn() || !this._icon)
            return;
        const up = -Math.round(this._size() * 0.12);
        this._icon.ease({
            translation_y: up,
            duration: 170,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._icon)
                    return;
                this._icon.ease({
                    translation_y: 0,
                    duration: 260,
                    mode: Clutter.AnimationMode.EASE_OUT_BOUNCE,
                });
            },
        });
    }

    _hopTwice() {
        if (!this._animationsOn() || !this._icon)
            return;
        const up = -Math.round(this._size() * 0.16);
        const hop = next => {
            if (!this._icon || this._state !== 'playing')
                return;
            this._icon.ease({
                translation_y: up,
                duration: 160,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (!this._icon)
                        return;
                    this._icon.ease({
                        translation_y: 0,
                        duration: 220,
                        mode: Clutter.AnimationMode.EASE_OUT_BOUNCE,
                        onComplete: next || null,
                    });
                },
            });
        };
        hop(() => hop(null));
    }

    _nod(times) {
        if (!this._animationsOn() || !this._icon)
            return;
        const down = Math.round(this._size() * 0.05);
        let i = 0;
        const step = () => {
            if (!this._icon || this._state !== 'eating')
                return;
            this._icon.ease({
                translation_y: i % 2 === 0 ? down : 0,
                duration: 220,
                mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                onComplete: () => {
                    i += 1;
                    if (i <= times)
                        step();
                },
            });
        };
        step();
    }

    _wiggle(times) {
        if (!this._animationsOn() || !this._icon)
            return;
        this._icon.set_pivot_point(0.5, 1.0);
        let i = 0;
        const step = () => {
            if (!this._icon || this._state !== 'petted') {
                if (this._icon)
                    this._icon.rotation_angle_z = 0;
                return;
            }
            this._icon.ease({
                rotation_angle_z: i % 2 === 0 ? 6 : -6,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                onComplete: () => {
                    i += 1;
                    if (i <= times) {
                        step();
                    } else if (this._icon) {
                        this._icon.ease({rotation_angle_z: 0, duration: 120});
                    }
                },
            });
        };
        step();
    }

    _popEffect(text) {
        if (!this._fx || !this._animationsOn())
            return;
        if (!this._container || !this._container.visible)
            return;
        const size = this._size();
        this._fx.remove_all_transitions();
        this._fx.text = text;
        this._fx.opacity = 0;
        this._fx.scale_x = 0.6;
        this._fx.scale_y = 0.6;
        this._fx.translation_y = Math.round(-size * 0.1);
        this._fx.visible = true;
        this._fx.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            translation_y: Math.round(-size * 0.42),
            duration: 320,
            mode: Clutter.AnimationMode.EASE_OUT_BACK,
            onComplete: () => {
                if (!this._fx)
                    return;
                this._fx.ease({
                    opacity: 0,
                    translation_y: Math.round(-size * 0.72),
                    duration: 620,
                    mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    onComplete: () => {
                        if (this._fx)
                            this._fx.visible = false;
                    },
                });
            },
        });
    }

    // ---- sound (optional, lazy, degrades to silence) ---------------------

    // Sound goes through Mutter's own player - the same one the shell uses
    // for notification sounds. No extra typelib needed (the GSound bindings
    // are not installed on a stock Ubuntu 24.04).
    _soundFileFor(kind) {
        const name = SOUND_FILES[kind];
        if (!name)
            return null;
        const path = GLib.build_filenamev([this._path, 'sounds', name]);
        return GLib.file_test(path, GLib.FileTest.EXISTS)
            ? Gio.File.new_for_path(path)
            : null;
    }

    _playSound(kind = 'bark', verbose = false) {
        if (this._destroyed || !this._settings)
            return;
        if (!this._settings.get_boolean('enable-sound'))
            return;
        let player = null;
        try {
            player = global.display.get_sound_player();
        } catch (_e) {
            return;
        }
        if (!player)
            return;
        const file = this._soundFileFor(kind);
        let played = false;
        if (file) {
            try {
                player.play_from_file(file, 'Desktop Dog', null);
                played = true;
            } catch (e) {
                console.error(`Desktop Dog: play_from_file failed for ` +
                    `"${kind}" (${file.get_path()}): ${e}`);
            }
        } else {
            console.error(`Desktop Dog: cue file for "${kind}" not found ` +
                `under ${this._path}/sounds`);
        }
        if (!played) {                       // fall back to a system sound
            try {
                player.play_from_theme(SOUND_THEME[kind] || 'bell',
                    'Desktop Dog', null);
            } catch (e) {
                console.error(`Desktop Dog: theme fallback failed: ${e}`);
            }
        }
        if (verbose) {
            console.log(`Desktop Dog: played "${kind}" ` +
                `(${played ? file.get_path() : 'theme fallback'})`);
        }
    }

    // Menu action: play a cue and report loudly in the journal, so a silent
    // pet can be diagnosed with: journalctl --user -b 0 | grep "Desktop Dog"
    _testSound() {
        const on = this._settings.get_boolean('enable-sound');
        console.log(`Desktop Dog: sound test - enable-sound=${on}`);
        if (!on)
            this._settings.set_boolean('enable-sound', true);
        this._playSound('bark', true);
        this._popEffect('♪');
    }

    // ---- idle irritation --------------------------------------------------
    //
    // Mutter's core idle monitor tells us when the *computer* has been idle
    // (no input at all) for a while, and when the user comes back.

    _idleOn() {
        return !this._destroyed && !!this._settings &&
            this._settings.get_boolean('idle-irritation');
    }

    _startIdleWatch() {
        this._stopIdleWatch();
        if (!this._idleOn())
            return;
        try {
            this._idleMonitor = global.backend.get_core_idle_monitor();
        } catch (_e) {
            this._idleMonitor = null;
            return;
        }
        const ms = Math.max(60, this._settings.get_int('idle-minutes') * 60) * 1000;
        this._idleWatchId = this._idleMonitor.add_idle_watch(ms,
            () => this._onUserIdle());
        this._activeWatchId = this._idleMonitor.add_user_active_watch(
            () => this._onUserBack());
    }

    _stopIdleWatch() {
        if (this._idleMonitor) {
            for (const id of [this._idleWatchId, this._activeWatchId]) {
                if (id) {
                    try {
                        this._idleMonitor.remove_watch(id);
                    } catch (_e) { /* already gone */ }
                }
            }
        }
        this._idleWatchId = 0;
        this._activeWatchId = 0;
        this._idleMonitor = null;
        this._annoyed = false;
    }

    _onUserIdle() {
        if (!this._idleOn() || this._settings.get_boolean('is-sleeping'))
            return;
        this._annoyed = true;
        this._syncActivityState();
    }

    _onUserBack() {
        const wasAnnoyed = this._annoyed;
        this._annoyed = false;
        // a user-active watch is one-shot, so re-arm it
        if (this._idleMonitor) {
            this._activeWatchId = this._idleMonitor.add_user_active_watch(
                () => this._onUserBack());
        }
        if (wasAnnoyed) {
            this._syncActivityState();
            // a little "oh, you're back" huff
            if (this._state === 'idle')
                this._enterTransient('mood', 'dog-wag', 1200);
        }
    }

    _shouldSulk() {
        return !this._destroyed && this._annoyed && this._idleOn() &&
            this._animationsOn() && !this._settings.get_boolean('is-sleeping');
    }

    _startSulking() {
        if (this._destroyed || this._state === 'sulking' || !this._icon)
            return;
        this._state = 'sulking';
        this._clearIdleTimer();
        this._stopSleepZ();
        this._resetIconTransforms();
        this._setIcon('dog-annoyed');
        this._startBreathing();
        this._shake();
    }

    // ---- bedtime schedule -------------------------------------------------
    //
    // Between "night-start" and "night-end" the pet curls up on its own.
    // Waking it by hand during the night snoozes the schedule for a while
    // instead of fighting you on the next tick.

    _isNightNow() {
        if (!this._settings)
            return false;
        const start = this._settings.get_int('night-start');
        const end = this._settings.get_int('night-end');
        if (start === end)
            return false;
        const hour = GLib.DateTime.new_now_local().get_hour();
        return start < end
            ? hour >= start && hour < end      // e.g. 1 -> 6
            : hour >= start || hour < end;     // e.g. 22 -> 6 (wraps midnight)
    }

    _startNightWatch() {
        this._stopNightWatch();
        if (this._destroyed || !this._settings)
            return;
        if (!this._settings.get_boolean('night-sleep'))
            return;
        this._checkNight();
        this._nightTimer = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT_IDLE, NIGHT_CHECK_MS, () => {
                if (this._destroyed) {
                    this._nightTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                this._checkNight();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _stopNightWatch() {
        if (this._nightTimer) {
            GLib.Source.remove(this._nightTimer);
            this._nightTimer = 0;
        }
    }

    _checkNight() {
        if (this._destroyed || !this._settings)
            return;
        if (!this._settings.get_boolean('night-sleep'))
            return;
        if (this._drag || this._transientTimer)
            return;                            // don't cut an interaction short
        const night = this._isNightNow();
        const sleeping = this._settings.get_boolean('is-sleeping');
        const now = GLib.get_monotonic_time() / 1000;

        if (night) {
            if (!sleeping && now >= this._nightSnoozeUntil) {
                this._autoSlept = true;
                this._enterSleep(true);
            }
        } else {
            this._nightSnoozeUntil = 0;
            if (sleeping && this._autoSlept) {
                this._autoSlept = false;
                this._wake(false);
            }
        }
    }

    // ---- activity awareness (music + focused app) ------------------------
    //
    // Opt-in. Two independent signals, both event-driven (no polling):
    //   * music  - any MPRIS player reporting PlaybackStatus == "Playing"
    //   * apps   - the focused application, via Shell.WindowTracker
    // Music makes the pet bob along; the focused app drives occasional
    // "mood beats" (a brief emotion, then back to idle).

    _activityOn() {
        return !this._destroyed && !!this._settings &&
            this._settings.get_boolean('activity-reactions');
    }

    _musicOn() {
        return this._activityOn() && this._settings.get_boolean('react-to-music');
    }

    _appsOn() {
        return this._activityOn() && this._settings.get_boolean('react-to-apps');
    }

    _applyActivitySettings() {
        if (this._destroyed)
            return;
        this._stopActivityEngine();
        if (this._activityOn())
            this._startActivityEngine();
        // settle into whichever resting state now applies
        if (this._state !== 'sleeping' && !this._transientTimer && !this._drag)
            this._rest();
    }

    _startActivityEngine() {
        if (this._musicOn())
            this._startMusicWatch();
        if (this._appsOn()) {
            this._startFocusWatch();
            this._scheduleMoodBeat();
        }
    }

    _stopActivityEngine() {
        this._stopMusicWatch();
        this._stopFocusWatch();
        this._clearMoodTimer();
        this._stopVibing(false);
        this._stopStudying(false);
        this._stopCoding(false);
        this._stopRunGait();
    }

    _syncActivityState() {
        if (this._destroyed || !this._container || !this._container.visible)
            return;
        // never interrupt sleep, an explicit reaction, or a drag
        if (this._state === 'sleeping' || this._drag || this._transientTimer)
            return;
        if (this._shouldSulk()) {
            if (this._state !== 'sulking') {
                this._stopVibing(false);
                this._stopStudying(false);
                this._stopCoding(false);
                this._startSulking();
            }
            return;
        }
        if (this._state === 'sulking')
            this._state = 'idle';        // user came back
        if (this._shouldVibe()) {
            if (!this._vibing) {
                this._stopStudying(false);
                this._startVibing();
            }
            return;
        }
        if (this._shouldStudy()) {
            if (!this._studying) {
                this._stopVibing(false);
                this._stopCoding(false);
                this._startStudying();
            }
            return;
        }
        if (this._shouldCode()) {
            if (!this._coding) {
                this._stopVibing(false);
                this._stopStudying(false);
                this._startCoding();
            }
            return;
        }
        if (this._vibing)
            this._stopVibing(true);
        else if (this._studying)
            this._stopStudying(true);
        else if (this._coding)
            this._stopCoding(true);
    }

    // --- studying (reading a page or document) ---

    _startStudying() {
        if (this._destroyed || this._studying || !this._icon)
            return;
        this._studying = true;
        this._state = 'studying';
        this._clearIdleTimer();
        this._stopSleepZ();
        this._resetIconTransforms();
        this._setIcon('dog-reading');
        this._startBreathing();
    }

    _stopStudying(goRest = true) {
        const wasStudying = this._studying;
        this._studying = false;
        if (wasStudying && this._state === 'studying')
            this._state = 'idle';
        if (wasStudying && goRest)
            this._rest();
    }

    // Music alone is not enough: whatever is actually on screen wins. The pet
    // only vibes when you are not busy with something else (the player itself
    // is focused, or you are not in a recognised app).
    _shouldVibe() {
        if (this._destroyed || !this._musicOn() || !this._musicPlaying)
            return false;
        if (!this._animationsOn() || this._settings.get_boolean('is-sleeping'))
            return false;
        return this._activity === 'media' || this._activity === 'other';
    }

    _shouldStudy() {
        if (this._destroyed || !this._appsOn())
            return false;
        if (!this._animationsOn() || this._settings.get_boolean('is-sleeping'))
            return false;
        return this._activity === 'reading';
    }

    _shouldCode() {
        if (this._destroyed || !this._appsOn())
            return false;
        if (!this._animationsOn() || this._settings.get_boolean('is-sleeping'))
            return false;
        return this._activity === 'coding';
    }

    _startCoding() {
        if (this._destroyed || this._coding || !this._icon)
            return;
        this._coding = true;
        this._state = 'coding';
        this._clearIdleTimer();
        this._stopSleepZ();
        this._resetIconTransforms();
        this._setIcon('dog-coding');
        this._startBreathing();
    }

    _stopCoding(goRest = true) {
        const wasCoding = this._coding;
        this._coding = false;
        if (wasCoding && this._state === 'coding')
            this._state = 'idle';
        if (wasCoding && goRest)
            this._rest();
    }

    // --- music (MPRIS over D-Bus) ---

    _startMusicWatch() {
        if (this._mprisPropsSubId)
            return;
        const bus = Gio.DBus.session;
        this._mprisPropsSubId = bus.signal_subscribe(
            null, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
            '/org/mpris/MediaPlayer2', null, Gio.DBusSignalFlags.NONE,
            () => this._scheduleMprisRescan());
        this._nameOwnerSubId = bus.signal_subscribe(
            'org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
            '/org/freedesktop/DBus', null, Gio.DBusSignalFlags.NONE,
            (conn, sender, path, iface, signal, params) => {
                const name = params.deepUnpack()[0];
                if (typeof name === 'string' &&
                    name.startsWith('org.mpris.MediaPlayer2.'))
                    this._scheduleMprisRescan();
            });
        this._rescanMpris();
    }

    _stopMusicWatch() {
        const bus = Gio.DBus.session;
        if (this._mprisPropsSubId) {
            bus.signal_unsubscribe(this._mprisPropsSubId);
            this._mprisPropsSubId = 0;
        }
        if (this._nameOwnerSubId) {
            bus.signal_unsubscribe(this._nameOwnerSubId);
            this._nameOwnerSubId = 0;
        }
        if (this._mprisRescanTimer) {
            GLib.Source.remove(this._mprisRescanTimer);
            this._mprisRescanTimer = 0;
        }
        this._musicPlaying = false;
    }

    _scheduleMprisRescan() {
        if (this._destroyed || this._mprisRescanTimer)
            return;
        this._mprisRescanTimer = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT_IDLE, 400, () => {
                this._mprisRescanTimer = 0;
                this._rescanMpris();
                return GLib.SOURCE_REMOVE;
            });
    }

    _rescanMpris() {
        if (this._destroyed || !this._musicOn())
            return;
        const bus = Gio.DBus.session;
        bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'ListNames', null,
            new GLib.VariantType('(as)'), Gio.DBusCallFlags.NONE, 2000, null,
            (src, res) => {
                if (this._destroyed)
                    return;
                let names;
                try {
                    names = bus.call_finish(res).deepUnpack()[0];
                } catch (_e) {
                    return;
                }
                const players = names.filter(n =>
                    n.startsWith('org.mpris.MediaPlayer2.'));
                if (players.length === 0) {
                    this._setMusicPlaying(false);
                    return;
                }
                let pending = players.length;
                let anyPlaying = false;
                for (const player of players) {
                    bus.call(player, '/org/mpris/MediaPlayer2',
                        'org.freedesktop.DBus.Properties', 'Get',
                        new GLib.Variant('(ss)',
                            ['org.mpris.MediaPlayer2.Player', 'PlaybackStatus']),
                        new GLib.VariantType('(v)'), Gio.DBusCallFlags.NONE,
                        1500, null,
                        (src2, res2) => {
                            if (this._destroyed)
                                return;
                            try {
                                const status = bus.call_finish(res2)
                                    .deepUnpack()[0].deepUnpack();
                                if (status === 'Playing')
                                    anyPlaying = true;
                            } catch (_e) {
                                // player vanished, or refused the call
                            }
                            pending -= 1;
                            if (pending === 0)
                                this._setMusicPlaying(anyPlaying);
                        });
                }
            });
    }

    _setMusicPlaying(playing) {
        if (this._musicPlaying === playing)
            return;
        this._musicPlaying = playing;
        this._syncActivityState();
    }

    // --- vibing to music ---

    _startVibing() {
        if (this._destroyed || this._vibing || !this._icon)
            return;
        this._vibing = true;
        this._state = 'vibing';
        this._clearIdleTimer();
        this._stopSleepZ();
        this._stopBreathing();
        this._resetIconTransforms();
        this._setIcon('dog-vibing');
        if (!this._animationsOn())
            return;
        const lift = Math.max(3, Math.round(this._size() * 0.07));
        this._icon.set_pivot_point(0.5, 1.0);
        this._icon.translation_y = 0;
        this._icon.rotation_angle_z = -4;
        this._icon.ease_property('translation-y', -lift, {
            duration: 420,
            mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
            repeatCount: -1,
            autoReverse: true,
        });
        this._icon.ease_property('rotation-angle-z', 4, {
            duration: 840,
            mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
            repeatCount: -1,
            autoReverse: true,
        });
        this._startNoteTimer();
    }

    _stopVibing(goRest = true) {
        this._stopNoteTimer();
        const wasVibing = this._vibing;
        this._vibing = false;
        if (this._icon) {
            this._icon.remove_transition('translation-y');
            this._icon.remove_transition('rotation-angle-z');
            this._icon.translation_y = 0;
            this._icon.rotation_angle_z = 0;
        }
        if (wasVibing && this._state === 'vibing')
            this._state = 'idle';
        if (wasVibing && goRest)
            this._rest();
    }

    _startNoteTimer() {
        this._stopNoteTimer();
        this._noteTimer = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT_IDLE, 5200, () => {
                if (this._destroyed || !this._vibing) {
                    this._noteTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                this._popEffect('♪');
                return GLib.SOURCE_CONTINUE;
            });
    }

    _stopNoteTimer() {
        if (this._noteTimer) {
            GLib.Source.remove(this._noteTimer);
            this._noteTimer = 0;
        }
    }

    // --- focused application ---

    _startFocusWatch() {
        if (this._focusAppId)
            return;
        const tracker = Shell.WindowTracker.get_default();
        this._focusAppId = tracker.connect('notify::focus-app',
            () => this._onFocusChanged());
        this._onFocusChanged();
    }

    _stopFocusWatch() {
        if (this._focusAppId) {
            Shell.WindowTracker.get_default().disconnect(this._focusAppId);
            this._focusAppId = 0;
        }
    }

    // Browser titles change when you switch tabs without changing focus, so
    // the title of the focused window is watched too.
    _watchTitle(win) {
        if (this._titleId && this._titleWindow) {
            try {
                this._titleWindow.disconnect(this._titleId);
            } catch (_e) { /* window already gone */ }
        }
        this._titleId = 0;
        this._titleWindow = null;
        if (!win)
            return;
        this._titleWindow = win;
        this._titleId = win.connect('notify::title',
            () => this._onFocusChanged());
    }

    _stripBrowserSuffix(title) {
        const t = title.toLowerCase();
        for (const suffix of BROWSER_SUFFIXES) {
            if (t.endsWith(suffix))
                return t.slice(0, -suffix.length);
        }
        return t;
    }

    // A browser window is "reading" or "fun" depending on the page title.
    _classifyPage(title) {
        const page = this._stripBrowserSuffix(title || '');
        const hit = key => page.includes(key.toLowerCase().trim());
        const fun = this._settings.get_strv('fun-sites');
        if (fun.some(hit))
            return 'fun';
        const study = this._settings.get_strv('study-sites');
        if (study.some(hit))
            return 'reading';
        return 'reading';          // anything unrecognised reads as studying
    }

    _onFocusChanged() {
        if (this._destroyed)
            return;
        let appId = '';
        try {
            const app = Shell.WindowTracker.get_default().focus_app;
            if (app)
                appId = app.get_id() || '';
        } catch (_e) {
            // nothing focused
        }
        let wmClass = '';
        let title = '';
        const win = global.display.focus_window;
        if (win) {
            wmClass = win.get_wm_class() || '';
            title = win.get_title() || '';
        }
        if (win !== this._titleWindow)
            this._watchTitle(win);

        const activity = this._classifyApp(appId, wmClass, title);
        const now = GLib.get_monotonic_time() / 1000;
        if (activity === 'coding') {
            // one coding "session" survives brief detours to other apps
            if (!this._codingSince ||
                now - this._lastCodingSeen > CODING_GAP_MS)
                this._codingSince = now;
            this._lastCodingSeen = now;
        }
        if (activity !== this._activity) {
            this._activity = activity;
            this._activitySince = now;
            this._greeted = false;
            this._syncActivityState();   // the visible app drives the pose
        }
    }

    _classifyApp(appId, wmClass, title = '') {
        const s = `${appId} ${wmClass}`.toLowerCase();
        const has = (...keys) => keys.some(k => s.includes(k));
        if (has('terminal', 'konsole', 'kitty', 'alacritty', 'tilix',
            'terminator', 'wezterm', 'ptyxis', 'foot', 'xterm', 'guake'))
            return 'coding';
        if (has('code', 'vscodium', 'cursor', 'sublime', 'atom', 'jetbrains',
            'intellij', 'pycharm', 'webstorm', 'clion', 'goland', 'phpstorm',
            'rubymine', 'android-studio', 'emacs', 'vim', 'zed', 'lapce',
            'geany', 'builder', 'netbeans', 'eclipse',
            'claude', 'anthropic'))        // Claude counts as coding too
            return 'coding';
        if (has('firefox', 'chrome', 'chromium', 'brave', 'vivaldi', 'opera',
            'edge', 'epiphany', 'zen-browser'))
            return this._classifyPage(title);     // study vs fun, by page title
        if (has('evince', 'papers', 'okular', 'zathura', 'atril', 'xreader',
            'foliate', 'calibre'))
            return 'reading';
        if (has('vlc', 'mpv', 'totem', 'celluloid', 'spotify', 'rhythmbox',
            'clementine', 'audacious'))
            return 'media';
        if (has('gimp', 'inkscape', 'blender', 'krita', 'darktable'))
            return 'creative';
        return 'other';
    }

    // --- mood beats ---

    _clearMoodTimer() {
        if (this._moodTimer) {
            GLib.Source.remove(this._moodTimer);
            this._moodTimer = 0;
        }
    }

    _scheduleMoodBeat() {
        this._clearMoodTimer();
        if (this._destroyed || !this._appsOn() || !this._animationsOn())
            return;
        if (!this._container || !this._container.visible)
            return;
        const freq = this._settings.get_int('animation-frequency'); // 0..100
        let base = 150000 - (freq / 100) * 90000;     // 150s .. 60s
        if (this._activity === 'fun')
            base *= 0.55;                             // livelier on fun sites
        const delay = Math.round(base * (0.75 + Math.random() * 0.5));
        this._moodTimer = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT_IDLE, delay, () => {
                this._moodTimer = 0;
                this._doMoodBeat();
                this._scheduleMoodBeat();
                return GLib.SOURCE_REMOVE;
            });
    }

    _doMoodBeat() {
        if (this._destroyed || !this._appsOn())
            return;
        if (this._state !== 'idle' && this._state !== 'coding')
            return;
        if (this._settings.get_boolean('is-sleeping'))
            return;
        const mood = this._pickMood();
        if (!mood)
            return;
        this._enterTransient('mood', mood.pose, mood.duration);
        if (mood.effect)
            this._popEffect(mood.effect);
        if (mood.motion === 'bounce')
            this._bounce();
        else if (mood.motion === 'shake')
            this._shake();
    }

    _pickMood() {
        const now = GLib.get_monotonic_time() / 1000;
        const roll = Math.random();

        if (this._activity === 'coding') {
            this._lastCodingSeen = now;
            const mins = this._codingSince ? (now - this._codingSince) / 60000 : 0;
            if (!this._greeted) {              // just sat down to work
                this._greeted = true;
                return {pose: 'dog-excited', effect: '★', duration: 1800,
                    motion: 'bounce'};
            }
            if (mins > 50) {                   // long haul: getting tired
                return roll < 0.55
                    ? {pose: 'dog-sad', effect: 'z', duration: 2200}
                    : {pose: 'dog-happy', effect: '♥', duration: 1500,
                        motion: 'bounce'};
            }
            if (mins > 25) {
                if (roll < 0.30)
                    return {pose: 'dog-sad', duration: 2000};
                if (roll < 0.45)
                    return {pose: 'dog-angry', duration: 1600, motion: 'shake'};
                return {pose: 'dog-happy', effect: '♥', duration: 1500,
                    motion: 'bounce'};
            }
            if (roll < 0.12)
                return {pose: 'dog-angry', duration: 1500, motion: 'shake'};
            if (roll < 0.40)
                return {pose: 'dog-excited', effect: '★', duration: 1600,
                    motion: 'bounce'};
            return {pose: 'dog-wag', duration: 1500};
        }

        if (this._activity === 'reading')
            return null;                      // the studying pose says it all

        if (this._activity === 'fun') {       // messing about online
            if (roll < 0.35)
                return {pose: 'dog-playing', effect: '★', duration: 1700,
                    motion: 'bounce'};
            if (roll < 0.70)
                return {pose: 'dog-excited', effect: '♥', duration: 1500,
                    motion: 'bounce'};
            return {pose: 'dog-wag', duration: 1400};
        }
        if (this._activity === 'creative')
            return {pose: 'dog-excited', effect: '★', duration: 1500,
                motion: 'bounce'};
        return null;                            // stay calm for anything else
    }

    _shake() {
        if (!this._animationsOn() || !this._icon)
            return;
        this._icon.set_pivot_point(0.5, 1.0);
        this._icon.ease({
            rotation_angle_z: -5,
            duration: 70,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._icon)
                    return;
                this._icon.ease({
                    rotation_angle_z: 5,
                    duration: 110,
                    mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                    onComplete: () => {
                        if (!this._icon)
                            return;
                        this._icon.ease({rotation_angle_z: 0, duration: 90});
                    },
                });
            },
        });
    }

    // ---- context menu ----------------------------------------------------

    _createMenu() {
        this._menu = new PopupMenu.PopupMenu(this._container, 0.5, St.Side.TOP);
        this._menu.actor.add_style_class_name('desktop-dog-menu');
        this._menuManager = new PopupMenu.PopupMenuManager(this._container);
        this._menuManager.addMenu(this._menu);
        Main.uiGroup.add_child(this._menu.actor);
        this._menu.actor.hide();

        // header showing the pet's name
        this._nameItem = new PopupMenu.PopupSeparatorMenuItem(this._petName());
        this._menu.addMenuItem(this._nameItem);

        this._petItem = this._menu.addAction(_('🐾  Pet'), () => this._reactPet());
        this._feedItem = this._menu.addAction(_('🍖  Feed'), () => this._reactFeed());
        this._menu.addAction(_('🎾  Play'), () => this._reactPlay());
        this._sleepItem = this._menu.addAction(_('😴  Sleep'), () => this._toggleSleep());

        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._soundItem = new PopupMenu.PopupSwitchMenuItem(
            _('🔊  Sound'), this._settings.get_boolean('enable-sound'));
        this._soundItem.connect('toggled', (_item, state) =>
            this._settings.set_boolean('enable-sound', state));
        this._menu.addMenuItem(this._soundItem);
        this._settingsIds.push(this._settings.connect('changed::enable-sound',
            () => this._soundItem.setToggleState(
                this._settings.get_boolean('enable-sound'))));

        this._activityItem = new PopupMenu.PopupSwitchMenuItem(
            _('🎧  React to my activity'),
            this._settings.get_boolean('activity-reactions'));
        this._activityItem.connect('toggled', (_item, state) =>
            this._settings.set_boolean('activity-reactions', state));
        this._menu.addMenuItem(this._activityItem);
        this._settingsIds.push(this._settings.connect('changed::activity-reactions',
            () => this._activityItem.setToggleState(
                this._settings.get_boolean('activity-reactions'))));

        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._menu.addAction(_('🔈  Test sound'), () => this._testSound());
        this._menu.addAction(_('📍  Reset position'), () => this._resetPosition());
        this._menu.addAction(_('🙈  Hide (turn extension off)'), () => this._hidePet());
        this._menu.addAction(_('⚙️  Preferences'), () => this._ext.openPreferences());

        this._updateMenuLabels();
    }

    _petName() {
        const name = (this._settings.get_string('pet-name') || '').trim();
        return name || _('Buddy');
    }

    _syncNameplate() {
        if (!this._nameplate || !this._container)
            return;
        this._nameplate.text = this._petName();
        this._nameplate.visible = this._container.hover;
    }

    _updateMenuLabels() {
        const name = this._petName();
        if (this._nameItem)
            this._nameItem.label.text = `🐶  ${name}`;
        if (this._petItem)
            this._petItem.label.text = `🐾  ${_('Pet')} ${name}`;
        if (this._feedItem)
            this._feedItem.label.text = `🍖  ${_('Feed')} ${name}`;
        if (this._sleepItem) {
            const sleeping = this._settings.get_boolean('is-sleeping');
            this._sleepItem.label.text = sleeping ? _('🌞  Wake up') : _('😴  Sleep');
        }
    }

    // "Hide" turns the whole extension off, so the pet comes back the obvious
    // way: flip the extension on again in Extensions / Extension Manager.
    // Deferred to an idle so our own call stack unwinds before teardown.
    _hidePet() {
        const uuid = this._ext.uuid;
        if (this._menu)
            this._menu.close();
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            Main.extensionManager.disableExtension(uuid);
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- pointer input ---------------------------------------------------

    _onPress(actor, event) {
        const button = event.get_button();

        if (button === 3) {                 // right-click -> context menu
            this._updateMenuLabels();
            this._menu.open(BoxPointer.PopupAnimation.FULL);
            return Clutter.EVENT_STOP;
        }

        if (button === 1) {                 // left -> click or drag
            if (this._menu.isOpen)
                this._menu.close();
            const [sx, sy] = event.get_coords();
            this._drag = {
                sx, sy,
                ox: this._container.x,
                oy: this._container.y,
                moved: false,
            };
            this._grab = global.stage.grab(this._container);
            this._dragEventId = this._container.connect('event',
                this._onDragEvent.bind(this));
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onDragEvent(actor, event) {
        if (!this._drag)
            return Clutter.EVENT_PROPAGATE;
        const type = event.type();

        if (type === Clutter.EventType.MOTION) {
            const [x, y] = event.get_coords();
            const dx = x - this._drag.sx;
            const dy = y - this._drag.sy;
            if (!this._drag.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
                this._drag.moved = true;
                // Moving the pet is NOT an interaction: no pose change and no
                // reaction. Only the in-place motion is stilled so the sprite
                // doesn't jitter under the cursor; the pose is left exactly as
                // it was and re-evaluated when you drop it.
                this._cancelTransient();
                this._hideBall();
                this._hideTreat();
                this._stopRunGait();
                this._clearIdleTimer();
                this._stopBreathing();
                this._icon.remove_all_transitions();
                this._icon.scale_x = 1;
                this._icon.scale_y = 1;
                this._icon.translation_x = 0;
                this._icon.translation_y = 0;
                this._icon.rotation_angle_z = 0;
            }
            if (this._drag.moved) {
                const [nx, ny] = this._clamp(this._drag.ox + dx, this._drag.oy + dy);
                this._container.set_position(nx, ny);
            }
            return Clutter.EVENT_STOP;
        }

        if (type === Clutter.EventType.BUTTON_RELEASE) {
            const moved = this._drag.moved;
            this._endDrag();
            if (moved) {
                this._savePosition();
                this._rest();
            } else {
                this._onClick();
            }
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _endDrag() {
        if (this._dragEventId && this._container) {
            this._container.disconnect(this._dragEventId);
            this._dragEventId = 0;
        }
        if (this._grab) {
            this._grab.dismiss();
            this._grab = null;
        }
        this._drag = null;
    }

    _clearSingleClickTimer() {
        if (this._singleClickTimer) {
            GLib.Source.remove(this._singleClickTimer);
            this._timeouts.delete(this._singleClickTimer);
            this._singleClickTimer = 0;
        }
    }

    // Double-click is measured between releases: Mutter's event object here
    // does not expose a click count.
    _onClick() {
        const now = GLib.get_monotonic_time() / 1000; // ms
        if (this._lastClickTime > 0 &&
            now - this._lastClickTime < DOUBLE_CLICK_MS) {
            this._lastClickTime = 0;
            this._clearSingleClickTimer();
            this._reactPlay();
            return;
        }
        this._lastClickTime = now;
        this._clearSingleClickTimer();
        this._singleClickTimer = this._addTimeout(DOUBLE_CLICK_MS + 30, () => {
            this._singleClickTimer = 0;
            this._lastClickTime = 0;
            this._reactHappy();
        });
    }
}

export default class DesktopDogExtension extends Extension {
    enable() {
        this._dog = new DogManager(this);
        this._dog.build();
    }

    disable() {
        if (this._dog) {
            this._dog.destroy();
            this._dog = null;
        }
    }
}