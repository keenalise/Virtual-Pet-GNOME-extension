/* Desktop Dog — preferences (libadwaita / GTK4, GNOME 46). */

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';

// NOTE: the preferences run in a separate process that registers the shell's
// JS under the capitalised /org/gnome/Shell/Extensions/js/ prefix. The
// lowercase resource:///org/gnome/shell/extensions/prefs.js path only exists
// inside gnome-shell itself, so importing that here fails with an ImportError.
import {ExtensionPreferences} from
    'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class DesktopDogPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const _ = this.gettext.bind(this);

        const POSITIONS = [
            ['bottom-right', _('Bottom-right')],
            ['bottom-left',  _('Bottom-left')],
            ['top-right',    _('Top-right')],
            ['top-left',     _('Top-left')],
            ['center',       _('Center')],
        ];
        this._positions = POSITIONS;

        const settings = this.getSettings();
        window.set_default_size(560, 640);

        const page = new Adw.PreferencesPage({title: _('Desktop Dog')});
        window.add(page);

        // ---- Your pet ----------------------------------------------------
        const identity = new Adw.PreferencesGroup({
            title: _('Your pet'),
            description: _('Use “Hide” in the pet’s right-click menu to turn the ' +
                'extension off; switch it back on here in Extensions to bring ' +
                'your pet back.'),
        });
        page.add(identity);

        const nameRow = new Adw.EntryRow({title: _('Name')});
        nameRow.text = settings.get_string('pet-name');
        nameRow.connect('changed', () => {
            const value = nameRow.text.trim();
            if (value !== settings.get_string('pet-name'))
                settings.set_string('pet-name', value);
        });
        settings.connect('changed::pet-name', () => {
            const value = settings.get_string('pet-name');
            if (nameRow.text !== value)
                nameRow.text = value;
        });
        identity.add(nameRow);

        // ---- Appearance ------------------------------------------------
        const appearance = new Adw.PreferencesGroup({title: _('Appearance')});
        page.add(appearance);

        const sizeRow = new Adw.SpinRow({
            title: _('Dog size'),
            subtitle: _('On-screen size in pixels'),
            adjustment: new Gtk.Adjustment({
                lower: 64, upper: 220, step_increment: 2, page_increment: 10,
                value: settings.get_int('dog-size'),
            }),
        });
        settings.bind('dog-size', sizeRow, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        appearance.add(sizeRow);

        const posRow = new Adw.ComboRow({
            title: _('Initial position'),
            subtitle: _('Corner used on first run and after “Reset position”'),
            model: this._positionModel(),
        });
        posRow.selected = Math.max(0, POSITIONS.findIndex(
            p => p[0] === settings.get_string('initial-position')));
        posRow.connect('notify::selected', () =>
            settings.set_string('initial-position', POSITIONS[posRow.selected][0]));
        settings.connect('changed::initial-position', () => {
            const i = POSITIONS.findIndex(
                p => p[0] === settings.get_string('initial-position'));
            if (i >= 0 && posRow.selected !== i)
                posRow.selected = i;
        });
        appearance.add(posRow);

        const fullscreenRow = new Adw.SwitchRow({
            title: _('Show over fullscreen windows'),
            subtitle: _('Keep your pet visible on top of videos and games ' +
                '(off: it politely steps aside)'),
        });
        settings.bind('show-in-fullscreen', fullscreenRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        appearance.add(fullscreenRow);

        // ---- Behaviour -------------------------------------------------
        const behaviour = new Adw.PreferencesGroup({
            title: _('Behaviour'),
            description: _('The dog never walks or jumps around on its own.'),
        });
        page.add(behaviour);

        const animRow = new Adw.SwitchRow({
            title: _('Enable animations'),
            subtitle: _('Master switch for idle and reaction animations'),
        });
        settings.bind('enable-animations', animRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        behaviour.add(animRow);

        const breatheRow = new Adw.SwitchRow({
            title: _('Idle breathing'),
            subtitle: _('Subtle breathing motion while idle'),
        });
        settings.bind('idle-breathing', breatheRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        behaviour.add(breatheRow);

        const freqRow = new Adw.SpinRow({
            title: _('Idle animation frequency'),
            subtitle: _('How often the dog blinks and wags (0 = rarely, 100 = often)'),
            adjustment: new Gtk.Adjustment({
                lower: 0, upper: 100, step_increment: 5, page_increment: 10,
                value: settings.get_int('animation-frequency'),
            }),
        });
        settings.bind('animation-frequency', freqRow, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        behaviour.add(freqRow);

        const soundRow = new Adw.SwitchRow({
            title: _('Enable sound'),
            subtitle: _('Short bundled cues: a yip, a munch and a yawn'),
        });
        settings.bind('enable-sound', soundRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        behaviour.add(soundRow);

        // ---- Bedtime -----------------------------------------------------
        const bedtime = new Adw.PreferencesGroup({
            title: _('Bedtime'),
            description: _('Your pet curls up on its own at night. Waking it ' +
                'by hand buys it ten minutes before it dozes off again.'),
        });
        page.add(bedtime);

        const nightRow = new Adw.SwitchRow({
            title: _('Sleep at night'),
            subtitle: _('Automatically sleep between the hours below'),
        });
        settings.bind('night-sleep', nightRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        bedtime.add(nightRow);

        const startRow = new Adw.SpinRow({
            title: _('Falls asleep at'),
            subtitle: _('Hour of day, 0–23'),
            adjustment: new Gtk.Adjustment({
                lower: 0, upper: 23, step_increment: 1, page_increment: 1,
                value: settings.get_int('night-start'),
            }),
        });
        settings.bind('night-start', startRow, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        settings.bind('night-sleep', startRow, 'sensitive',
            Gio.SettingsBindFlags.GET);
        bedtime.add(startRow);

        const endRow = new Adw.SpinRow({
            title: _('Wakes up at'),
            subtitle: _('Hour of day, 0–23'),
            adjustment: new Gtk.Adjustment({
                lower: 0, upper: 23, step_increment: 1, page_increment: 1,
                value: settings.get_int('night-end'),
            }),
        });
        settings.bind('night-end', endRow, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        settings.bind('night-sleep', endRow, 'sensitive',
            Gio.SettingsBindFlags.GET);
        bedtime.add(endRow);

        // ---- Reactions ---------------------------------------------------
        const reactions = new Adw.PreferencesGroup({
            title: _('React to what you’re doing'),
            description: _('Your pet can notice music playback and which app ' +
                'you’re using. Nothing you type is read, and nothing leaves ' +
                'your computer.'),
        });
        page.add(reactions);

        const activityRow = new Adw.SwitchRow({
            title: _('Enable reactions'),
            subtitle: _('Master switch for activity-based behaviour'),
        });
        settings.bind('activity-reactions', activityRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        reactions.add(activityRow);

        const musicRow = new Adw.SwitchRow({
            title: _('Vibe to music'),
            subtitle: _('Bob along while a media player is playing (MPRIS)'),
        });
        settings.bind('react-to-music', musicRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        settings.bind('activity-reactions', musicRow, 'sensitive',
            Gio.SettingsBindFlags.GET);
        reactions.add(musicRow);

        const appsRow = new Adw.SwitchRow({
            title: _('Moods while working'),
            subtitle: _('Excited, happy, grumpy or tired depending on the app ' +
                'you’re focused on and how long you’ve been at it'),
        });
        settings.bind('react-to-apps', appsRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        settings.bind('activity-reactions', appsRow, 'sensitive',
            Gio.SettingsBindFlags.GET);
        reactions.add(appsRow);

        // ---- Sites -------------------------------------------------------
        const sites = new Adw.PreferencesGroup({
            title: _('Websites'),
            description: _('Comma-separated keywords matched against the ' +
                'browser window title. GNOME only exposes the window title, ' +
                'not the URL, so match on words that appear in the page title.'),
        });
        page.add(sites);

        const mkList = (key, title, subtitle) => {
            const row = new Adw.EntryRow({title});
            row.set_tooltip_text(subtitle);
            row.text = settings.get_strv(key).join(', ');
            row.connect('changed', () => {
                const list = row.text.split(',')
                    .map(v => v.trim()).filter(v => v.length > 0);
                const cur = settings.get_strv(key);
                if (list.join('\u0000') !== cur.join('\u0000'))
                    settings.set_strv(key, list);
            });
            settings.connect(`changed::${key}`, () => {
                const joined = settings.get_strv(key).join(', ');
                if (row.text !== joined)
                    row.text = joined;
            });
            sites.add(row);
            return row;
        };
        mkList('study-sites', _('Study sites'),
            _('Pet puts on glasses and studies'));
        mkList('fun-sites', _('Fun sites'),
            _('Pet messes about instead'));

        // ---- Attention ----------------------------------------------------
        const attention = new Adw.PreferencesGroup({
            title: _('Attention'),
            description: _('Your pet notices when you have wandered off.'),
        });
        page.add(attention);

        const sulkRow = new Adw.SwitchRow({
            title: _('Get irritated when ignored'),
            subtitle: _('Sulk after the computer has been idle a while'),
        });
        settings.bind('idle-irritation', sulkRow, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        attention.add(sulkRow);

        const sulkMinRow = new Adw.SpinRow({
            title: _('Patience'),
            subtitle: _('Minutes of no input before sulking'),
            adjustment: new Gtk.Adjustment({
                lower: 1, upper: 180, step_increment: 1, page_increment: 5,
                value: settings.get_int('idle-minutes'),
            }),
        });
        settings.bind('idle-minutes', sulkMinRow, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        settings.bind('idle-irritation', sulkMinRow, 'sensitive',
            Gio.SettingsBindFlags.GET);
        attention.add(sulkMinRow);

        // ---- Position / reset -----------------------------------------
        const maintenance = new Adw.PreferencesGroup({title: _('Position & reset')});
        page.add(maintenance);

        const resetPosRow = new Adw.ActionRow({
            title: _('Reset position'),
            subtitle: _('Move the dog back to the initial corner'),
        });
        const resetPosBtn = new Gtk.Button({
            label: _('Reset'),
            valign: Gtk.Align.CENTER,
        });
        resetPosBtn.connect('clicked', () =>
            settings.set_boolean('reset-position', true));
        resetPosRow.add_suffix(resetPosBtn);
        resetPosRow.activatable_widget = resetPosBtn;
        maintenance.add(resetPosRow);

        const resetAllRow = new Adw.ActionRow({
            title: _('Reset all settings'),
            subtitle: _('Restore every option (including position) to defaults'),
        });
        const resetAllBtn = new Gtk.Button({
            label: _('Reset all'),
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        resetAllBtn.connect('clicked', () =>
            settings.list_keys().forEach(key => settings.reset(key)));
        resetAllRow.add_suffix(resetAllBtn);
        resetAllRow.activatable_widget = resetAllBtn;
        maintenance.add(resetAllRow);
    }

    _positionModel() {
        const model = new Gtk.StringList();
        for (const [, label] of this._positions)
            model.append(label);
        return model;
    }
}