import pandas as pd,sys,json
df=pd.read_csv(sys.argv[1])
cols=['Energy (kcal)','Protein (g)','Carbs (g)','Fat (g)','Fiber (g)','Water (g)','Sodium (mg)','Saturated (g)','Cholesterol (mg)','Potassium (mg)','Alcohol (g)']
T=df[df.Group=='Total'].set_index('Date')[cols]
M=df[df.Group!='Total'].groupby('Date')[cols].sum()
diff=(T-M).abs().max(); print("Total vs sum(meals) max abs diff:\n",diff.round(2).to_dict())
L=T[T['Energy (kcal)']>0]; print("logged days",len(L),"of",len(T))
print(L.describe().round(1).T[['mean','50%','min','max']])
L.index=pd.to_datetime(L.index); print(L.resample('MS').mean()[cols[:6]].round(0).to_string())
# compare with workbook
W=pd.DataFrame(json.load(open('wb.json'))['days']).set_index('date'); W.index=pd.to_datetime(W.index)
j=L.join(W[['cal','pro','carb','fat']],how='inner').dropna(subset=['cal'])
j['dk']=j['Energy (kcal)']-j['cal']; print("overlap days",len(j),"kcal diff abs median",j.dk.abs().median().round(1),"days |diff|>50:",(j.dk.abs()>50).sum())
print(j[j.dk.abs()>50][['Energy (kcal)','cal','Protein (g)','pro']].head(15))
missing_in_wb=L.index.difference(W.dropna(subset=['cal']).index); print("cronometer-logged days not in workbook intake:",len(missing_in_wb))
# fiber in workbook? none. Fiber cronometer recent
print("fiber last 90d mean", L['Fiber (g)'][-90:].mean().round(1), "water(g) last 60", L['Water (g)'][-60:].mean().round(0))
