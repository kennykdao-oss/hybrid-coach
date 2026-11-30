import pandas as pd,json,numpy as np
W=pd.DataFrame(json.load(open('wb.json'))['days']); W['date']=pd.to_datetime(W.date); W=W.set_index('date')
C=pd.read_csv('/root/.claude/uploads/c27dac92-f4fc-56ad-9e6d-46350cc6a17f/69d7df24-dailysummary.csv'); C=C[C.Group=='Total']; C['date']=pd.to_datetime(C.Date); C=C.set_index('date')
yr=W.loc['2025-11-24':'2026-11-16']
print("Workbook last-52wk: intake logged days",yr.cal.notna().sum(),"/",len(yr),"weights",yr.weight.notna().sum())
yr2=yr.copy(); yr2['dow']=yr2.index.day_name()
print((yr2.groupby('dow').cal.apply(lambda s:s.isna().mean())*100).round(0).to_dict())
print("mean logged kcal by dow",yr2.groupby('dow').cal.mean().round(0).to_dict())
w=yr.weight.rolling(7,min_periods=4).mean()
print("7d avg start",w.dropna().iloc[:3].round(1).tolist(),"end",w.dropna().iloc[-3:].round(1).tolist())
# linear fit on weight
s=yr.weight.dropna(); x=(s.index-s.index[0]).days; b=np.polyfit(x,s.values,1)[0]; print("slope lb/wk",round(b*7,3),"implied deficit kcal/d",round(-b*3500,0))
print("mean logged kcal",round(yr.cal.mean()),"pro",round(yr.pro.mean()),"carb",round(yr.carb.mean()),"fat",round(yr.fat.mean()),"steps",round(yr.steps.mean()),"sleep",round(yr.sleep.mean(),2))
print("days <1200 kcal logged",(yr.cal<1200).sum(),"days fat<35",(yr.fat<35).sum(),"carb<100",(yr.carb<100).sum(),"of",yr.cal.notna().sum())
# full-history phases: avg weekly rate of change in long phases
for a,b2,name in [('2022-07-12','2022-11-07','2022 maint 2645'),('2022-11-08','2023-03-13','2022-23 meet cut'),('2023-07-11','2024-04-29','2023-24 gain'),('2024-04-30','2024-06-17','2024 spring cut'),('2024-10-15','2025-01-13','late-2024 plateau'),('2025-01-14','2025-09-01','2025 cut'),('2025-09-02','2026-05-18','2025-26 cut'),('2026-06-23','2026-11-16','HYROX summer/fall')]:
    p=W.loc[a:b2]; s=p.weight.dropna(); x=(s.index-s.index[0]).days; sl=np.polyfit(x,s.values,1)[0]*7 if len(s)>10 else None
    print(f"{name:22s} {a}..{b2} wt {s.iloc[:7].mean():.1f}->{s.iloc[-7:].mean():.1f} slope {sl:+.2f} lb/wk  tgt {p.tcal.mean():.0f} logged {p.cal.mean():.0f} ({p.cal.notna().mean()*100:.0f}% days) pro {p.pro.mean():.0f} carb {p.carb.mean():.0f} fat {p.fat.mean():.0f} steps {p.steps.mean():.0f} sleep {p.sleep.mean():.1f}")
# sleep, adherence
print("sleep nights <7h last yr %", round((yr.sleep<7).mean()*100))
