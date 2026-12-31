import csv
files = {
 'dec12':'/workspace/xj-scan/attachments/xj_2026-12-12T15-13-40-581Z.csv',
 'dec15':'/workspace/xj-scan/attachments/xj_2026-12-15T13-00-20-927Z.csv',
 'dec22':'/workspace/jb5/dec22.csv',
 'dec28':'/home/box/agent-data/agents/437b4c81-d0ce-4e37-90e1-89c3f43790fe/attachments/1b259cb09054213461222ca759a344ab261d214fbf7cb764d98dd28604e71e08.csv',
}
M={'rpm':'Engine speed (rpm)','ect':'Coolant temp (°F)','iat':'Intake air temp (°F)','tps':'Throttle position (V)','map':'MAP (psi)','o2':'Upstream O2 (V)','batt':'Battery voltage (V)','spark':'Spark advance (°)','iac':'Target idle air (steps)','spd':'Vehicle speed (mph)','ltft':'Long-term fuel trim (counts)','ifa':'Idle fuel adaptation (counts)'}
def load(k):
    out=[]
    for r in csv.DictReader(open(files[k])):
        d={'t':float(r['elapsed_s']),'time':r['time']}
        for a,c in M.items():
            v=r.get(c,'')
            held='(held)' in v
            v=v.replace(' (held)','').strip()
            try: d[a]=float(v)
            except: d[a]=None
            d[a+'_held']=held
        d['gear']=r.get('Gear','')
        out.append(d)
    return out
