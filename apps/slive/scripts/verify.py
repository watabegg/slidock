#!/usr/bin/env python3
"""Run the actual native app, collect its QA result, then stop only that process."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import time

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--config', type=Path, default=root / 'artifacts/local-config.json')
parser.add_argument('--cwd', type=Path, default=root)
parser.add_argument('--timeout', type=float, default=90)
parser.add_argument('--resync-on-resume', action='store_true',
                    help='start the probe deck with resync enabled, then restore its settings')
parser.add_argument('--log', type=Path, default=root / 'artifacts/runtime-qa.log')
args = parser.parse_args()
args.log = args.log.resolve()
args.log.parent.mkdir(parents=True, exist_ok=True)
args.config = args.config.resolve()
config = json.loads(args.config.read_text())
source_root = Path(config['approvedSourceRoot']).resolve()
sources = {deck_id: Path(item['source']).resolve() for deck_id, item in config['notes'].items()}
if any(not source.is_relative_to(source_root) for source in sources.values()):
    raise SystemExit('notes source outside the approved root')
original = {source: source.read_bytes() for source in sources.values()}
probe = any(deck['id'] == 'probe' for deck in config.get('decks', []))
if args.resync_on_resume and not probe:
    parser.error('--resync-on-resume requires the probe deck')
settings = args.config.with_name(f'.{args.config.name}.slive-settings.json')
original_settings = settings.read_bytes() if probe and settings.exists() else None
process = None
qa = None
error = None
try:
    if args.resync_on_resume:
        prefs = json.loads(original_settings) if original_settings is not None else {
            'theme': 'light', 'remote': None,
        }
        settings.write_text(json.dumps({**prefs, 'resyncOnResume': True}))
    with args.log.open('w') as output:
        process = subprocess.Popen([str(root / 'target/debug/slive'), '--config', str(args.config)], cwd=args.cwd, env={**os.environ, 'NATIVE_POC_QA': '1'}, stdout=output, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + args.timeout
        while time.monotonic() < deadline:
            for line in args.log.read_text(errors='replace').splitlines():
                if not line.startswith('VIEWER_READY presenter '):
                    continue
                try:
                    report = json.loads(line.split(' ', 2)[2]).get('qa', {})
                except (ValueError, IndexError):
                    continue
                if 'complete' in report:
                    qa = report
                    break
            if qa is not None:
                break
            if process.poll() is not None:
                error = f'native process exited {process.returncode} before QA result'
                break
            time.sleep(0.2)
        if qa is None and error is None:
            error = f'QA did not finish within {args.timeout:g}s'
finally:
    if process is not None and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
    if probe:
        if original_settings is not None:
            settings.write_bytes(original_settings)
        else:
            settings.unlink(missing_ok=True)

def startup_record(prefix):
    return next((json.loads(line.removeprefix(prefix))
                 for line in args.log.read_text(errors='replace').splitlines()
                 if line.startswith(prefix)), None)

def forwarding_record():
    phases = {}
    phase = None
    errors = []
    audience_tokens = set()
    phase_tokens = {}
    for line in args.log.read_text(errors='replace').splitlines():
        if not line.startswith('VIEWER_READY '):
            continue
        _, role, payload = line.split(' ', 2)
        report = json.loads(payload)
        marker = report.get('qa', {}).get('forwardPhase')
        if role == 'presenter' and marker:
            phase = phases.setdefault(marker, {'presenter': [], 'audience': []})
            phase_tokens[marker] = []
        if role == 'audience' and report.get('loaded'):
            token = report['documentToken']
            if token not in audience_tokens and phase is not None:
                phase_tokens[next(reversed(phases))].append(token)
            audience_tokens.add(token)
        message = report.get('diagnostic', {}).get('message', '')
        if message.startswith('FWD_PROBE '):
            event = json.loads(message.removeprefix('FWD_PROBE '))
            if event['type'] == 'error':
                errors.append({'role': role, 'event': event})
            if phase is not None:
                phase[role].append(event)

    def events(name, role, kind=None):
        records = phases.get(name, {}).get(role, [])
        return [event for event in records if kind is None or event['type'] == kind]

    def last(name, role, kind):
        return next(iter(reversed(events(name, role, kind))), {})

    roles = ('presenter', 'audience')

    def counts(name):
        return [[record['count'] for record in events(name, role, 'button')] for role in roles]

    if args.resync_on_resume:
        positions = [last(name, role, 'wheel').get('position') for name, role in
                     [('resync-off-camera', 'presenter'), ('resync-camera', 'audience')]]
        drift = (math.dist(*positions) / max(math.hypot(*positions[0]), 1e-9)
                 if all(positions) else None)
        return {
            'checks': {
                'started_with_resync_enabled': bool(qa and qa.get('resyncEnabled')),
                'initial_button_click_forwarded': counts('resync-seed-button') == [[1], [1]],
                'delta_drift_at_most_two_percent': drift is not None and drift <= 0.02,
                'camera_reloads_once': len(phase_tokens.get('resync-camera', [])) == 1,
                'other_page_is_replayed_on_visit': counts('resync-other-page') == [[], [1]],
                'other_page_live_click_follows_history':
                    counts('resync-other-page-live') == [[2], [2]],
                'off_clicks_remain_local': counts('resync-off-button') == [[3, 4], []],
                'same_page_catches_up_then_replays_live_click':
                    counts('resync-button') == [[5], [1, 2, 3, 4, 5]],
                'same_page_reloads_once': len(phase_tokens.get('resync-button', [])) == 1,
                'in_flight_input_leaves_history_dirty':
                    len(phase_tokens.get('resync-dirty-resume', [])) == 1,
                'clean_resume_keeps_document': phase_tokens.get('resync-no-input') == [],
                'blackout_off_clicks_remain_local': counts('resync-blackout-off') == [[6, 7], []],
                'resync_works_during_blackout':
                    counts('resync-blackout') == [[8], list(range(1, 9))]
                    and len(phase_tokens.get('resync-blackout', [])) == 1,
                'no_probe_errors': not errors,
            },
            'relativeCameraDifference': drift,
            'resyncedCameraPositions': positions,
            'clickCountsByPhase': {name: counts(name) for name in phases
                                   if any(counts(name))},
            'audienceDocumentTokensByPhase': phase_tokens,
            'probeErrors': errors,
        }

    down, up = ([last('drag', role, kind).get('position') for role in roles]
                for kind in ('pointerdown', 'pointerup'))
    drift = math.dist(*up) / max(math.hypot(*up[0]), 1e-9) if all(up) else None
    distances = [last('wheel', role, 'wheel').get('distance') for role in roles]
    click_counts = [[record['count'] for record in events('click', role, 'button')]
                    for role in roles]
    checks = {
        'started_with_resync_disabled': bool(qa and qa.get('resyncEnabled') is False),
        'resume_preserves_two_click_difference':
            counts('no-resync-off-button') == [[2, 3], []]
            and counts('no-resync-button') == [[4], [2]],
        'resume_keeps_document': phase_tokens.get('no-resync-button') == [],
        'hidden_input_remains_local': bool(events('hidden', 'presenter', 'pointermove'))
                                      and not events('hidden', 'audience'),
        'drag_changes_both_cameras': all(a and b and math.dist(a, b) > 0.01
                                        for a, b in zip(down, up)),
        'delta_drift_at_most_two_percent': drift is not None and drift <= 0.02,
        'wheel_distances_match': all(value is not None for value in distances)
                                 and math.isclose(*distances, rel_tol=1e-6)
                                 and all(value < math.hypot(*pos)
                                         for value, pos in zip(distances, up) if pos),
        'off_only_moves_presenter': bool(events('off', 'presenter', 'wheel'))
                                    and not events('off', 'audience'),
        'on_resumes_forwarding': all(events('on', role, 'wheel') for role in roles),
        'blackout_drag_changes_audience_camera':
            bool(a := last('blackout', 'audience', 'pointerdown').get('position'))
            and bool(b := last('blackout', 'audience', 'pointerup').get('position'))
            and math.dist(a, b) > 0.01,
        'page_change_cancels_audience_drag': bool(events('page-reset', 'audience', 'pointercancel')),
        'button_clicked_once_per_role': click_counts == [[1], [1]],
        'no_probe_errors': not errors,
    }
    return {
        'checks': checks,
        'relativeCameraDifference': drift,
        'cameraBeforeDrag': down,
        'cameraAfterDrag': up,
        'wheelDistances': distances,
        'clickCounts': click_counts,
        'resumeClickCounts': counts('no-resync-button'),
        'audienceDocumentTokensByPhase': phase_tokens,
        'probeErrors': errors,
    }


startup = startup_record('STARTUP_WINDOWS ')
decorations = startup_record('WINDOW_DECORATIONS ')
startup_ok = startup == {'presenterVisible': True, 'audienceVisible': False}
decorations_ok = decorations == {'presenter': False, 'audience': True}
unchanged = all(source.read_bytes() == before for source, before in original.items())
result = {
    'startupWindows': startup,
    'startupPassed': startup_ok,
    'windowDecorations': decorations,
    'qa': qa,
    'error': error,
    'sourceRestored': unchanged,
    'sourceSHA256': {
        deck_id: hashlib.sha256(path.read_bytes()).hexdigest()
        for deck_id, path in sources.items()
    },
    'log': args.log.name,
}
if probe:
    result['forwarding'] = forwarding_record()
if (args.config.parent / 'notes-before.md').exists() and (args.config.parent / 'notes-after.md').exists():
    with (root / 'artifacts/notes-save.diff').open('w') as diff:
        subprocess.run(['git', 'diff', '--no-index', str(args.config.parent / 'notes-before.md'), str(args.config.parent / 'notes-after.md')], stdout=diff, check=False)
args.log.with_suffix('.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
print(json.dumps(result, ensure_ascii=False, indent=2))
passed = (startup_ok and decorations_ok and qa is not None and qa.get('complete') is True
          and qa.get('qaCommands', 0) > 0
          and all(item['pass'] for item in qa.get('assertions', [])) and unchanged)
if 'forwarding' in result:
    passed = passed and all(result['forwarding']['checks'].values())
raise SystemExit(0 if passed else 1)
