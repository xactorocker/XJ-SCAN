from load import *
import collections
def med(xs):
    xs=sorted(x for x in xs if x is not None)
    return round(xs[len(xs)//2],2) if xs else None
def cond(r):
    if r['rpm'] is None or r['rpm']<400: return 'off/crank'
    spd=(r['spd'] or 0)/2
    tps=r['tps'] if r['tps'] is not None else 0.9
    if spd<2:
        if r['rpm']<1100: return 'idle'
        return 'free rev'
    if tps<0.95 and (r['map'] or 9)<4.0: return 'decel'
    if spd>=35: return 'cruise'
    return 'low-speed drive'
def o2stats(rs):
    o=[r['o2'] for r in rs if r['o2'] is not None]
    if not o: return None,None,None,None
    rich=sum(1 for v in o if v>0.45)/len(o)
    # crossings of 0.45
    cr=0; prev=None
    for v in o:
        s=v>0.45
        if prev is not None and s!=prev: cr+=1
        prev=s
    dur=rs[-1]['t']-rs[0]['t'] if len(rs)>1 else 0
    return round(rich,2), round(sum(o)/len(o),3), cr, round(min(o),2)
def segs(rows, pred, minlen=20):
    out=[];cur=[]
    for r in rows:
        if pred(r):
            cur.append(r)
        else:
            if cur and cur[-1]['t']-cur[0]['t']>=minlen: out.append(cur)
            cur=[]
    if cur and cur[-1]['t']-cur[0]['t']>=minlen: out.append(cur)
    return out
