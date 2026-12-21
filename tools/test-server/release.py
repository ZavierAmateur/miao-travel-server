#!/usr/bin/python3
"""Installed as /usr/local/sbin/miao-release. Only the test game API is switchable."""
import datetime as dt
import fcntl,hashlib,io,json,os,re,secrets,shutil,subprocess as sp,sys,tarfile,tempfile,time
from pathlib import Path

BASE=Path('/var/lib/miao-releases')
CFG=Path('/opt/miao-test/compose.import-api.yaml')
STATE=BASE/'state.json'
API='miao-test-import-api-api-1'
DB='miao-test-import-db-1'
REPO='miao-travel-test:'
INITIAL='dev-5c8099a4a2b8'
INITIAL_ID='sha256:162d57397444f985ff9acb4c0f421033ce073e3f8da11deeaf81a7cbcb51be31'
SCHEMA={'src/db/pg/schema.ts':'cc1b9f70ccf79d455666fb047d6383b4ca454417736cce1a73fed34b716c138f',
        'src/db/pg/migrate.ts':'3d6449c6295acc76d3f544a3bda04a8285b6db234fb9a5ad2d2fd725240a63d0'}
PROBE="""(async()=>{for(const [url,code] of [['/health',200],['/v1/announcements?platform=wechat',200],['/v1/assets',401],['/admin/v1/auth/me',404]]){
const r=await fetch('http://127.0.0.1:3000'+url,{signal:AbortSignal.timeout(5000)});
if(r.status!==code)throw Error(url);
if(url==='/health'){const j=await r.json();if(j.status!=='ok'||j.service!=='miao-user-rebuild')throw Error('health');}
}})().catch(()=>process.exit(1))"""

def need(ok,msg):
    if not ok:raise ValueError(msg)

def sha(data):return hashlib.sha256(data).hexdigest()

def tag(s):
    need(s==INITIAL or re.fullmatch('rc-[0-9a-f]{16}',s),'invalid release')
    return REPO+s

def ship(s):
    return s in ('package.json','package-lock.json','tsconfig.json','tsconfig.build.json') or bool(
        re.fullmatch(r'src/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ts',s))

def config_tag(data):
    m=re.search(r'  image: miao-travel-test:([a-z0-9-]+)\n',data)
    need(m,'game compose image not found')
    need(sha(data.replace(tag(m[1]),'@IMAGE@').encode())=='93a7cb2569e82231c3468a1c2e0636a995fd929ab65a1bb50a33a3aa08c73f86','compose drift')
    return m[1]

def switch(old,new,apply):
    try:apply(new)
    except BaseException:
        apply(old)
        raise

def run(*args,**kw):
    kw.setdefault('timeout',120)
    kw.setdefault('stdout',sp.PIPE)
    kw.setdefault('stderr',sp.PIPE)
    p=sp.run(args,**kw)
    if p.returncode:
        raise RuntimeError('command failed: '+' '.join(map(str,args[:2]))+' rc='+str(p.returncode))
    return p.stdout.decode().strip() if p.stdout else ''

def record(msg):
    text=dt.datetime.now().astimezone().isoformat(timespec='seconds')+' '+msg
    with (BASE/'history.log').open('a') as f:f.write(text+'\n')
    print(text,flush=True)

def write(path,text):
    tmp=path.with_name('.'+path.name+'.pending')
    with tmp.open('w') as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)

def save(state):write(STATE,json.dumps(state,sort_keys=True)+'\n')

def image_id(version):
    return run('docker','image','inspect','--format','{{.Id}}',tag(version))

def check_image(state,version):
    need(image_id(version)==state['images'][version],'release image changed or missing')

def live_id():
    return run('docker','inspect','-f','{{.Image}}',API)

def db_id():
    return run('docker','inspect','-f','{{.Id}}',DB)

def compose(config,project,*args,**kw):
    return run('docker','compose','-p',project,'-f',str(config),*args,**kw)

def apply(config,project,version):
    compose(config,project,'up','-d','--no-deps','--pull','never','--wait','--wait-timeout','60','api')
    cid=compose(config,project,'ps','-q','api')
    need(cid and run('docker','inspect','-f','{{.Image}}',cid)==image_id(version),'unexpected image')
    run('docker','exec',cid,'node','-e',PROBE,timeout=30)
    print('API checks OK',version,'health=200 announcements=200 assets=401 admin=404',flush=True)

def website():
    host='api-test.sujiegame.com'
    for path,code in [('/health','200'),('/v1/announcements?platform=wechat','200'),('/v1/assets','401'),('/admin/v1/auth/me','404')]:
        actual=run('curl','--noproxy','*','--max-time','6','--resolve',host+':443:127.0.0.1',
                   '-sS','-o','/dev/null','-w','%{http_code}','https://'+host+path)
        need(actual==code,'HTTPS failure '+path)
    print('HTTPS checks OK',flush=True)

def build(head):
    need(re.fullmatch('[0-9a-f]{40}',head),'git baseline invalid')
    data=sys.stdin.buffer.read(16*1024*1024+1)
    need(len(data)<=16*1024*1024,'large source archive')
    with tempfile.TemporaryDirectory(dir=BASE) as work:
        root=Path(work)
        hashes={}
        total=0
        with tarfile.open(fileobj=io.BytesIO(data),mode='r|gz') as tf:
            for obj in tf:
                name=obj.name
                total+=obj.size
                need(total<=40*1024*1024 and obj.isfile() and ship(name) and name not in hashes,'bad input')
                body=tf.extractfile(obj).read()
                out=root/name
                out.parent.mkdir(parents=True,exist_ok=True)
                out.write_bytes(body)
                hashes[name]=sha(body)
        for name,expected in SCHEMA.items():
            need(hashes.get(name)==expected,'database migration must be reviewed separately')
        need({'package.json','package-lock.json','tsconfig.json','tsconfig.build.json','src/server.ts'}<=hashes.keys(),'missing input')
        dockerfile=(BASE/'Dockerfile').read_bytes()
        need(sha(dockerfile)=='5bd27e121808cdc12718dc92d95c7989b3b14688596644ca4de2fa9f95697daa','Dockerfile changed')
        (root/'Dockerfile').write_bytes(dockerfile)
        hashes['Dockerfile']=sha(dockerfile)
        fingerprint=sha(json.dumps(hashes,sort_keys=True).encode())
        version='rc-'+fingerprint[:16]
        state=json.loads(STATE.read_text())
        if version in state['images']:
            check_image(state,version)
        else:
            print('Building',version,'source digest',fingerprint,flush=True)
            with (BASE/'build.log').open('wb') as log:
                run('docker','build','--pull=false','-t',tag(version),str(root),stdout=log,stderr=sp.STDOUT,timeout=750)
        info=dict(base=head,digest=fingerprint,files=hashes,image=image_id(version))
        write(BASE/(version+'.json'),json.dumps(info,sort_keys=True)+'\n')
        return version,info

class TrialError(Exception):pass

def rehearse(old,new):
    # Provision an independent Compose project. No live credentials, published ports or shared volumes.
    project='miao-drill-'+secrets.token_hex(5)
    latest=run('/usr/local/sbin/miao-pg','check').split()[0]
    need(re.fullmatch(r'\d{8}T\d{6}Z',latest),'invalid backup id')
    dump=Path('/var/backups/miao-test/postgres')/latest/'database.dump'
    pg_image=run('docker','inspect','-f','{{.Config.Image}}',DB)
    need(re.fullmatch('postgres@sha256:[a-f0-9]{64}',pg_image),'unexpected db image')
    with tempfile.TemporaryDirectory(dir='/run',prefix='miao-drill-') as work:
        path=Path(work)
        secret=secrets.token_hex(32)
        (path/'password').write_text(secret)
        (path/'password').chmod(0o444)
        conf=path/'trial.json'
        db={'image':pg_image,'environment':{'POSTGRES_PASSWORD':secrets.token_hex(32)},
            'tmpfs':['/var/lib/postgresql/data:size=480m'],'mem_limit':'768m','cpus':1,
            'healthcheck':{'test':['CMD','pg_isready','-h','127.0.0.1','-U','postgres'],'interval':'2s','retries':22}}
        api={'image':tag(old),'read_only':True,'cap_drop':['ALL'],'security_opt':['no-new-privileges:true'],
             'mem_limit':'384m','cpus':1,'volumes':[str(path/'password')+':/run/secrets/db-password:ro'],
             'environment':dict(APP_ENV='test',NODE_ENV='production',PGUSER='miao_test_app',ADMIN_ENABLED='false',
               PGHOST='db',PGPORT='5432',PGDATABASE='miao_test_import',PERSISTENCE_DRIVER='postgres',
               PGPASSWORD_FILE='/run/secrets/db-password',JWT_SECRET=secrets.token_hex(32)),
             'healthcheck':{'test':['CMD','node','-e',"fetch('http://127.0.0.1:3000/health').then(r=>{if(!r.ok) process.exit(1)}).catch(()=>process.exit(1))"],'interval':'2s','retries':10}}
        spec={'services':{'db':db,'api':api},'networks':{'default':{'internal':True}}}
        write(conf,json.dumps(spec))
        def trial(version):
            api['image']=tag(version)
            write(conf,json.dumps(spec))
            apply(conf,project,version)
        try:
            compose(conf,project,'up','-d','--pull','never','--wait','--wait-timeout','60','db')
            cid=compose(conf,project,'ps','-q','db')
            need(cid and cid!=db_id() and run('docker','inspect','-f','{{index .Config.Labels "com.docker.compose.project"}}',cid)==project,'not isolated')
            pg=['docker','exec','-i','-u','postgres',cid]
            roles="CREATE ROLE miao_test_app LOGIN PASSWORD '"+secret+"'; CREATE ROLE miao_test_migrator; CREATE ROLE miao_test_console;"
            run(*pg,'psql','-X','-U','postgres','-v','ON_ERROR_STOP=1',input=roles.encode())
            with dump.open('rb') as f:
                run(*pg,'pg_restore','--exit-on-error','--create','-U','postgres','-d','postgres',stdin=f,timeout=300)
            print('Restored isolated snapshot',latest,flush=True)
            trial(old)
            def simulate_failure(version):
                trial(version)
                if version==new:raise TrialError('simulated rejection after checks')
            try:switch(old,new,simulate_failure)
            except TrialError:print('Rollback drill OK',new,'->',old,flush=True)
        finally:
            compose(conf,project,'down','--timeout','10')

def backup():
    run('systemctl','start','miao-pg-backup.service',timeout=780)
    stamp=run('/usr/local/sbin/miao-pg','check').split()[0]
    age=time.time()-dt.datetime.strptime(stamp,'%Y%m%dT%H%M%SZ').replace(tzinfo=dt.timezone.utc).timestamp()
    need(0<=age<=900,'no recent backup')
    record('backup '+stamp)
    return stamp

def activate(state,target,action):
    old=state['active']
    need(target!=old,'already running')
    if action=='deploy':
        need(target==state.get('candidate') and state.get('tested_against')==old,'prepare this release again')
    else:
        need(target==state.get('previous'),'only the previous live version can be restored')
    check_image(state,target)
    template=CFG.read_text()
    need(config_tag(template)==old,'live config changed')
    database=db_id()
    if action=='deploy':
        website()
        backup()
    record(action+' starting '+old+' -> '+target)
    def install(version):
        check_image(state,version)
        value=template.replace(tag(old),tag(version))
        need(config_tag(value)==version,'image substitution failed')
        write(CFG,value)
        apply(CFG,'miao-test-import-api',version)
        website()
        need(db_id()==database,'database container changed')
        if version==target:
            save(dict(state,active=target,previous=old,candidate=None,tested_against=None))
        else:
            save(state)
            record('automatic fallback OK '+old)
    switch(old,target,install)
    record(action+' OK '+target+' previous='+old)

def health():
    p=sp.run(['/usr/local/sbin/miao-status'],capture_output=True,text=True,timeout=110)
    report=json.loads(p.stdout)
    print('监控',report['status'],report['at'],' '.join(report['issues']))
    for labels in [
        [('api','游戏接口'),('db','数据库'),('https','HTTPS'),('tls_days','证书剩余天数')],
        [('cpu_pct','CPU %'),('memory_pct','内存 %'),('disk_pct','磁盘 %'),('pg_connections','数据库连接数')],
        [('backup_age_h','备份距今小时'),('verified_age_h','演练距今小时'),('mac_age_h','Mac 同步距今小时')]
    ]:
        print('  '.join(label+' '+str(report.get(key,'未知')) for key,label in labels))
    need(p.returncode==0,'请检查监控异常')

def main(args):
    action=args[0]
    if action=='history':
        print('\n'.join((BASE/'history.log').read_text().splitlines()[-24:]))
        return
    if action=='health':
        health()
        return
    current=config_tag(CFG.read_text())
    if action=='init':
        need(not STATE.exists() and current==INITIAL and live_id()==image_id(INITIAL)==INITIAL_ID,'unexpected baseline')
        website()
        save(dict(active=current,previous=None,candidate=None,images={current:INITIAL_ID}))
        record('baseline '+current)
        return
    state=json.loads(STATE.read_text())
    if action=='status':
        print('测试机 43.139.80.86，游戏 API / PostgreSQL')
        for key in ('active','previous','candidate'):
            version=state.get(key)
            print({'active':'正在运行','previous':'上一个版本','candidate':'待发布'}[key],key,version or '-',state['images'].get(version,'')[:19])
        print('compose',current,'running image',live_id()[:19])
        health()
        website()
    need(current==state['active'] and live_id()==state['images'][current],'active drift: inspect before proceeding')
    check_image(state,current)
    if action=='status':return
    if action=='backup':
        backup()
        return
    if action=='prepare':
        need(shutil.disk_usage('/var/lib/docker').free>5*1024**3,'less than 5 GiB free')
        old_db=db_id()
        old_api=run('docker','inspect','-f','{{.Id}}',API)
        website()
        version,info=build(args[1])
        need(version!=current,'source already active')
        record('built '+version+' base='+args[1])
        rehearse(current,version)
        need(old_db==db_id() and old_api==run('docker','inspect','-f','{{.Id}}',API) and live_id()==state['images'][current],'live drift')
        website()
        state['images'][version]=info['image']
        state.update(candidate=version,tested_against=current)
        save(state)
        record('ready '+version+' tested_against='+current+' live unchanged')
        return
    if action in ('deploy','rollback') and len(args)==2:
        tag(args[1])
        activate(state,args[1],action)
        return
    raise ValueError('invalid command')

if __name__=='__main__':
    os.umask(0o077)
    os.chdir(BASE)
    args=sys.argv[1:]
    with (BASE/'publish.lock').open('w') as lock:
        if args and args[0] not in ('status','history','health'):
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        try:main(args)
        except Exception as err:
            record('FAILED '+str(err)[:180].replace('\n',' '))
            sys.exit(1)
