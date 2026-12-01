"""Ember Crypt backend: Python owns all damage, stats, waves, upgrades and scores.
Run:  python server.py   then open http://localhost:8000   (no pip installs needed)
"""
import json, os, random, threading, time, uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
SCORE_FILE = os.path.join(ROOT, "scores.json")
LOCK, RUNS = threading.Lock(), {}

TOTAL_WAVES, ENEMY_SCORE, BOSS_SCORE, IFRAMES, WAVE_HEAL = 10, 100, 500, 0.5, 15

# Sword = faster attacks, gun = higher damage per hit
WEAPONS = {
    "sword": dict(dmg=14, cooldown=0.30, range=85, arc=1.7, bspeed=0),
    "gun":   dict(dmg=40, cooldown=0.80, range=0,  arc=0,   bspeed=720),
}
UPGRADES = {
    "dmg":   ("Sharpened",   "+25% damage"),
    "spd":   ("Quick Hands", "+20% attack speed"),
    "hp":    ("Vitality",    "+30 max HP and heal 30"),
    "move":  ("Swift Boots", "+12% move speed"),
    "crit":  ("Lucky Strike", "+10% crit chance (crits deal 2x)"),
    "heal":  ("Medkit",      "Restore 50% of max HP"),
}


def composition(wave):
    """Wave 1 = 3 melee + 1 shooter. Each later wave adds +3 melee (even waves)
    or +1 shooter (odd waves). Wave 5 and 10 are boss-only."""
    if wave == 5:
        return {"boss_melee": 1}
    if wave == 10:
        return {"boss_shooter": 1}
    melee, shooter = 3, 1
    for w in range(2, wave + 1):
        if w in (5, 10):
            continue
        if w % 2 == 0:
            melee += 3
        else:
            shooter += 1
    return {"melee": melee, "shooter": shooter}


def enemy_stats(kind, w):
    if kind == "melee":
        return dict(hp=30 + 6 * w, speed=75 + 3 * w)
    if kind == "shooter":
        return dict(hp=24 + 5 * w, speed=45, cooldown=1.6, bspeed=260)
    if kind == "boss_melee":   # charges at the player after a warning
        return dict(hp=700, speed=60, charge_speed=650, warn=1.2)
    return dict(hp=1500, speed=50, cooldown=1.6, bspeed=280)  # boss_shooter


def damage_to_player(src, w):
    return round({"melee": 8 + 0.6 * w, "bullet": 7 + 0.6 * w,
                  "boss_melee": 18, "boss_charge": 35, "boss_bullet": 12}[src])


def new_run(weapon):
    p = dict(WEAPONS[weapon], weapon=weapon, hp=100, max=100, speed=220, crit=0.05)
    return dict(p=p, wave=0, score=0, kills=0, enemies={}, last_hit=0.0,
                over=False, won=False, nid=1, start=time.time(), elapsed=0)


def start_wave(run):
    run["wave"] += 1
    run["enemies"], out = {}, []
    for kind, n in composition(run["wave"]).items():
        for _ in range(n):
            e = dict(enemy_stats(kind, run["wave"]), id=run["nid"], kind=kind)
            run["nid"] += 1
            run["enemies"][e["id"]] = {"kind": kind, "hp": e["hp"]}
            out.append(e)
    return {"wave": run["wave"], "enemies": out}


def hit_enemy(run, eid):
    e = run["enemies"].get(eid)
    if not e or run["over"]:
        return {"ignored": True}
    p = run["p"]
    crit = random.random() < p["crit"]
    dmg = round(p["dmg"] * (2 if crit else 1))
    e["hp"] -= dmg
    out = dict(dmg=dmg, crit=crit, hp=max(0, e["hp"]), dead=e["hp"] <= 0,
               cleared=False, victory=False)
    if out["dead"]:
        del run["enemies"][eid]
        run["kills"] += 1
        run["score"] += BOSS_SCORE if e["kind"].startswith("boss") else ENEMY_SCORE
        if not run["enemies"]:
            out["cleared"] = True
            out["victory"] = run["wave"] >= TOTAL_WAVES
            p["hp"] = min(p["max"], p["hp"] + WAVE_HEAL)
            if out["victory"]:
                run["over"] = run["won"] = True
                run["elapsed"] = round(time.time() - run["start"])
    out["score"], out["playerHp"] = run["score"], p["hp"]
    return out


def hit_player(run, src):
    p, now = run["p"], time.time()
    if run["over"] or now - run["last_hit"] < IFRAMES:
        return {"dmg": 0, "hp": p["hp"], "dead": False}
    run["last_hit"] = now
    dmg = damage_to_player(src, run["wave"])
    p["hp"] = max(0, p["hp"] - dmg)
    if p["hp"] == 0:
        run["over"] = True
        run["elapsed"] = round(time.time() - run["start"])
    return {"dmg": dmg, "hp": p["hp"], "dead": p["hp"] == 0}


def apply_upgrade(run, key):
    p = run["p"]
    if key == "dmg":    p["dmg"] = round(p["dmg"] * 1.25)
    elif key == "spd":  p["cooldown"] = round(p["cooldown"] / 1.2, 3)
    elif key == "hp":   p["max"] += 30; p["hp"] = min(p["max"], p["hp"] + 30)
    elif key == "move": p["speed"] = round(p["speed"] * 1.12)
    elif key == "crit": p["crit"] = min(0.75, round(p["crit"] + 0.10, 2))
    elif key == "heal": p["hp"] = min(p["max"], p["hp"] + p["max"] // 2)
    return {"player": p}


def load_scores():
    try:
        with open(SCORE_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def handle(route, d):
    if route == "new":
        if d.get("weapon") not in WEAPONS:
            raise ValueError("unknown weapon")
        sid = uuid.uuid4().hex
        RUNS[sid] = new_run(d["weapon"])
        return {"sid": sid, "player": RUNS[sid]["p"]}
    run = RUNS[d["sid"]]
    if route == "wave":      return start_wave(run)
    if route == "hit_enemy": return hit_enemy(run, int(d["id"]))
    if route == "hit_player": return hit_player(run, d["src"])
    if route == "upgrades":
        keys = random.sample(list(UPGRADES), 3)
        return {"options": [dict(key=k, name=UPGRADES[k][0], desc=UPGRADES[k][1]) for k in keys]}
    if route == "upgrade":   return apply_upgrade(run, d["key"])
    if route == "submit":
        scores = load_scores()
        elapsed = run["elapsed"] or round(time.time() - run["start"])
        scores.append(dict(name=(d.get("name") or "Player")[:12], score=run["score"],
                           wave=run["wave"], time=elapsed, weapon=run["p"]["weapon"], won=run["won"]))
        scores = sorted(scores, key=lambda s: -s["score"])[:20]
        with open(SCORE_FILE, "w") as f:
            json.dump(scores, f)
        return {"ok": True}
    raise ValueError("unknown route")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, *a):
        pass

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/api/scores"):
            return self.send_json(load_scores())
        super().do_GET()

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        data = json.loads(self.rfile.read(n) or b"{}")
        with LOCK:
            try:
                out = handle(self.path.split("/api/")[-1], data)
            except Exception as ex:
                return self.send_json({"error": str(ex)}, 400)
        self.send_json(out)


if __name__ == "__main__":
    print("Ember Crypt running at http://localhost:8000  (Ctrl+C to stop)")
    ThreadingHTTPServer(("127.0.0.1", 8000), Handler).serve_forever()
