#!/usr/bin/env python3
"""In which order the compute server takes the copies of Foresay's passes, and what `status` says of it (A11-1295). Installed beside foresay-loop and the gate, which use it. Run as foresay.

    foresay_turns.py kubectl <words>      `k3s kubectl <words>`; a Job that `create -f -` is given is first labelled with its pass's order and name
    foresay_turns.py by-hand <pid> <dev_loop.sh's words>
                                          writes down the pass that process is, which the gate did not hand in, so that `status` lists it while the process lives

A pass makes its copies one by one as it goes, so the order is set where a copy is made. Kueue takes a queue by priority and then by age, and nothing that runs is stopped (queues.yaml). The order comes from
FORESAY_COPY_ORDER (first, usual or last); where that is not set, a production exam is first and everything else usual."""
import datetime, glob, json, os, statistics, subprocess, sys, time

ORDERS = ('first', 'usual', 'last')      # the better one first
CLASSES = {'first': 'foresay-first', 'last': 'foresay-last'}      # the classes of queues.yaml. A usual copy has none, which Kueue counts as 0
PRIORITY_LABEL, PASS_LABEL = 'kueue.x-k8s.io/priority-class', 'foresay-pass'
KUBECTL = ('k3s', 'kubectl')
RECORD = 'order.json'      # in runs/<name>/: what the pass was handed in with
COPIES = 24      # what the server reads at once (copy_pod.py of Foresay)
REST_SECONDS = 60      # what a pass takes beside its reading, where no pass was timed
ASK_SECONDS = 10      # how long `status` waits for the cluster


def say(text): print(f'foresay_turns: {text}', file=sys.stderr, flush=True)


# ---- a copy

def order_of(env):
    asked = env.get('FORESAY_COPY_ORDER')
    if not asked: return 'first' if env.get('EXAM', '').startswith('production-exam') else 'usual'
    if asked in ORDERS: return asked
    say(f'{asked!r} is no order: taken as usual')
    return 'usual'


def label_of(name): return f'{name}.end' if name.endswith('-') else name      # a label's value ends in a letter or a digit, and a pass's name has no point


def labelled(text, env):
    """The Job of `text` with its labels; what is no Job in JSON comes back as it is."""
    try: job = json.loads(text)
    except ValueError: return text
    if not isinstance(job, dict) or job.get('kind') != 'Job': return text
    labels = job.setdefault('metadata', {}).setdefault('labels', {})
    order = order_of(env)
    if order in CLASSES: labels[PRIORITY_LABEL] = CLASSES[order]
    if env.get('FORESAY_PASS'): labels[PASS_LABEL] = label_of(env['FORESAY_PASS'])
    return json.dumps(job)


def kubectl(words):
    command = [*KUBECTL, *words]
    if words[-3:] != ['create', '-f', '-']: os.execvp(command[0], command)
    code = subprocess.run(command, input=labelled(sys.stdin.read(), os.environ), text=True, check=False).returncode
    return code if code >= 0 else 128 - code


# ---- a pass's order, set as it is handed in

def pages_of(asked, before=None):
    """What a pass reads, in words that two passes of the same pages share."""
    if asked[0] == '--only':
        if asked[1].startswith('worst:'): return f'--only {asked[1]} of {before}'      # which pages are the worst is read from the --before pass
        return ' '.join(['--only', *sorted(set(asked[1].split(',')))])
    return ' '.join(['--full', *asked[3:4]])      # the set of --also; the reason of a full pass says nothing of its pages


def order_for(pages, first, repeated):
    """(the order, why): `first` is the reason given with --first, `repeated` the pass of the same commit and pages."""
    if first is not None: return 'first', first
    if repeated: return 'last', f'the same commit and pages as {repeated}'
    if pages.startswith('--full'): return 'first', 'a full pass'
    return 'usual', 'a reading of some pages'


def record(folder, commit, pages, order, because):
    with open(os.path.join(folder, RECORD), 'w', encoding='utf-8') as f: json.dump({'commit': commit, 'pages': pages, 'order': order, 'because': because}, f)


def recorded(folder):
    """What `record` wrote, or None: a pass handed in before this was, and one whose file cannot be read, have none."""
    try:
        with open(os.path.join(folder, RECORD), encoding='utf-8') as f: found = json.load(f)
    except FileNotFoundError: return None
    except (OSError, ValueError) as error:
        say(f'{folder}/{RECORD} cannot be read: {error}')
        return None
    return found


# ---- a pass started by hand, which has no folder in runs/

def by_hand_folder(home): return os.path.join(home, '.local/share/a11ign/dev-loop/by-hand')


def began_at(proc, pid):
    """When the process began, in the kernel's words, which tells it from a later one of the same number; None where there is no such process."""
    try:
        with open(os.path.join(proc, str(pid), 'stat'), encoding='utf-8') as f: return f.read().rsplit(')', 1)[1].split()[19]
    except (OSError, IndexError): return None


def note_by_hand(pid, words, env, proc='/proc'):
    """Writes down the pass that process `pid` is. One that only scores reads nothing and is none."""
    if '--score-only' in words: return
    home = env['HOME']
    noted = {'pid': pid, 'began': began_at(proc, pid), 'since': time.time(), 'out': os.path.basename(words[0].rstrip('/')) if words else '',
             'loopHome': env.get('DEV_LOOP_HOME') or os.path.join(home, '.local/share/a11ign/dev-loop'), 'order': order_of(env), 'pages': '--full' if '--full' in words else '--only'}
    os.makedirs(by_hand_folder(home), exist_ok=True)
    with open(os.path.join(by_hand_folder(home), f'{pid}.json'), 'w', encoding='utf-8') as f: json.dump(noted, f)


def by_hand(home, proc):
    """The passes started by hand that are under way, each as `shown` takes one. What was written of one whose process is gone is removed."""
    found = []
    for path in sorted(glob.glob(os.path.join(by_hand_folder(home), '*.json'))):
        try:
            with open(path, encoding='utf-8') as f: noted = json.load(f)
            began = began_at(proc, noted['pid'])
            if began is None or began != noted['began']:
                os.remove(path)
                continue
            found.append({'name': f"hand.{noted['pid']}", 'out': noted['out'], 'record': {'order': noted['order'], 'because': 'started by hand', 'pages': noted['pages']},
                          'loopHome': noted['loopHome'], 'since': noted['since'], 'atWork': True, 'waitsFor': None, 'begun': True})
        except (OSError, ValueError, KeyError, TypeError) as error: say(f'{path} cannot be read: {error}')
    return found


# ---- what `status` says of the passes under way

def age_of(utc, now):
    """The seconds since a time the cluster wrote; 0 where it has written none yet."""
    return max(0.0, now - datetime.datetime.fromisoformat(utc.replace('Z', '+00:00')).timestamp()) if utc else 0.0


def copies_by_pass(home, now):
    """{a pass's label: (the seconds each running copy has run, how many copies wait)}, from one question to the cluster; None where it gives no answer."""
    try:
        asked = subprocess.run([*KUBECTL, 'get', 'jobs', '-n', 'foresay', '-o', 'json'], capture_output=True, text=True, check=True, timeout=ASK_SECONDS,
                               env={**os.environ, 'KUBECONFIG': os.path.join(home, '.kube/config')})
        found = {}
        for job in json.loads(asked.stdout)['items']:
            name = job['metadata'].get('labels', {}).get(PASS_LABEL)
            if not name or any(each['type'] in ('Complete', 'Failed') and each['status'] == 'True' for each in job.get('status', {}).get('conditions', [])): continue
            running, waiting = found.get(name, ([], 0))
            if job['spec'].get('suspend'): waiting += 1      # a Job that Kueue holds back is suspended
            else: running.append(age_of(job.get('status', {}).get('startTime'), now))
            found[name] = running, waiting
        return found
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError) as error:
        say(f'the cluster does not say which copies run and wait: {error}')
        return None


def seconds_left(loop_home, now, ran, since=0):
    """The seconds of each page that a pass has still to read, or to end reading, from the queues in its loop's home (page_queue.py). None before it has listed its pages;
    ValueError where they cannot be counted. A page is taken before its copy has room to run, so `ran` (the seconds each running copy of the pass has run) says how far the longest-taken pages are;
    None where the cluster did not say, and then each counts from when it was taken. A queue last written before `since` is an earlier pass's, in a home that passes share."""
    queues = sorted(path for path in glob.glob(os.path.join(loop_home, 'queue-*.json')) if os.path.getmtime(path) >= since)
    if not queues: return None
    pages = []
    for path in queues:
        try:
            with open(path, encoding='utf-8') as f: pages += json.load(f)['pages'].values()
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as error: raise ValueError(f'{path} cannot be read: {error}') from error
    open_ones = sorted((page for page in pages if page['state'] in ('pending', 'taken')), key=lambda page: page.get('started', now) if page['state'] == 'taken' else now)
    known = [page['known'] for page in pages if page['known'] is not None]
    if open_ones and not known: raise LookupError('no page of it has a time')
    usual = statistics.median(known) if known else 0
    taken = [now - page['started'] for page in open_ones if page['state'] == 'taken']
    done = taken if ran is None else sorted(ran, reverse=True)[:len(taken)]
    done += [0.0] * (len(open_ones) - len(done))      # the taken ones come first, longest-taken first: a page beyond the running copies waits, and so does a pending one
    return [max(0.0, (usual if page['known'] is None else page['known']) - seconds) for page, seconds in zip(open_ones, done)]


def rest_seconds(times_file, scope):
    """What the last pass of this kind took beside its reading (page_times.py)."""
    try:
        with open(times_file, encoding='utf-8') as f: return float(json.load(f)['rest'][scope])
    except (OSError, ValueError, KeyError, TypeError): return REST_SECONDS


def seconds_to_end(left, order, others, rest):
    """A forecast for what is handed in now. `others` is (order, seconds left) of each other pass: all work of a better order is ahead, and of each pass of its own order no more than its own, since
    those take turns."""
    own, rank = sum(left), ORDERS.index(order)
    ahead = sum(work if ORDERS.index(each) < rank else min(work, own) if each == order else 0 for each, work in others)
    return max((own + ahead) / COPIES, max(left, default=0)) + rest


def work_of(passes, now, copies):
    """{name: (seconds left of each page, None)} or {name: (None, why it is not known)} of the passes. A pass whose queue cannot be read is not in it."""
    found = {}
    for each in passes:
        if not each['atWork']: found[each['name']] = None, 'its unit is gone without an end'
        elif each['waitsFor']: found[each['name']] = None, f"it waits for the pass {each['waitsFor']}"
        elif not each['begun']: found[each['name']] = None, 'it waits for its turn'
        else:
            ran = None if copies is None else copies.get(label_of(each['name']), ([], 0))[0]
            try: left = seconds_left(each['loopHome'], now, ran, each.get('since', 0))
            except LookupError as why: found[each['name']] = None, str(why)
            except (OSError, ValueError, TypeError) as why: say(f"the end of {each['name']} is not forecast: {why}")
            else: found[each['name']] = left, None if left is not None else 'it is building: its pages are not listed yet'
    return found


def expected_end(each, work, orders, times_file, now):
    """The fields of `status` that say when the pass `each` should end, or why that is not known; none where work that may be ahead of it cannot be counted."""
    name, order = each['name'], orders[each['name']]
    if name not in work: return {}
    left, why = work[name]
    if why: return {'endNotKnown': why}
    if any(other not in work and ORDERS.index(of_other) <= ORDERS.index(order) for other, of_other in orders.items()): return {}
    others = [(orders[other], sum(pages)) for other, (pages, _) in work.items() if other != name and pages is not None]
    rest = rest_seconds(times_file, 'full' if each['record']['pages'].startswith('--full') else 'only')
    return {'shouldEnd': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(now + seconds_to_end(left, order, others, rest)))}


def shown(passes, home, now):
    """{name: what `status` adds to it} for each pass under way that has an order. Each pass is {name, record, loopHome, atWork, waitsFor, begun}; `record` is None for one with no order."""
    told = [each for each in passes if each['record']]
    if not told: return {}
    copies = copies_by_pass(home, now)
    work = work_of(passes, now, copies)
    orders = {each['name']: each['record']['order'] if each['record'] else 'usual' for each in passes}
    times_file = os.path.join(home, '.local/share/a11ign/dev-loop-page-times.json')
    answer = {}
    for each in told:
        name = each['name']
        fields = answer[name] = {'order': orders[name], 'orderBecause': each['record']['because']}
        if copies is not None:
            running, waiting = copies.get(label_of(name), ([], 0))
            fields['copiesRunning'], fields['copiesWaiting'] = len(running), waiting
        fields.update(expected_end(each, work, orders, times_file, now))
    return answer


if __name__ == '__main__':
    if sys.argv[1:2] == ['kubectl']: sys.exit(kubectl(sys.argv[2:]))
    if sys.argv[1:2] != ['by-hand'] or len(sys.argv) < 3: sys.exit('foresay_turns.py kubectl <words> | by-hand <pid> <words>')
    note_by_hand(int(sys.argv[2]), sys.argv[3:], os.environ)
