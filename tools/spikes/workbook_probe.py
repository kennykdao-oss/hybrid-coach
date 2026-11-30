import openpyxl,sys,json,datetime as dt
X=sys.argv[1]
wf=openpyxl.load_workbook(X,data_only=False)['Nutrition']
wv=openpyxl.load_workbook(X,data_only=True)['Nutrition']
cols="date weight cal carb fat pro stress steps sleep tcal tcarb tfat tpro coach client".split()
days=[];weeks=[];label=None;cur=None;oddities=[]
def num(v):
    return v if isinstance(v,(int,float)) and not isinstance(v,bool) else None
for r in range(4,wf.max_row+1):
    a_f=wf.cell(r,1).value; a=wv.cell(r,1).value
    vals={c:wv.cell(r,i+1).value for i,c in enumerate(cols)}
    if isinstance(a_f,str) and 'Averages' in a_f: continue
    if isinstance(a,str):
        label=a; continue
    if isinstance(a,dt.datetime):
        d={'row':r,'date':a.date().isoformat(),'label':label}
        for k in cols[1:13]:
            v=vals[k]; d[k]=num(v)
            if v is not None and num(v) is None: d[k+'_raw']=str(v)
        d['tcal_formula']=str(wf.cell(r,10).value)
        for k in ('coach','client'):
            if vals[k]: d[k]=str(vals[k])
        days.append(d)
    elif any(v is not None for v in vals.values()):
        oddities.append((r,{k:str(v)[:60] for k,v in vals.items() if v is not None}))
json.dump({'days':days,'oddities':oddities},open(sys.argv[2],'w'),indent=1,default=str)
print(len(days),days[0]['date'],days[-1]['date'],'oddities',len(oddities))
