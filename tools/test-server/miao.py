#!/usr/bin/python3
"""Mac operator commands for the Guangzhou game API only."""
import hashlib,io,json,os,re,subprocess as sp,sys,tarfile,tempfile
from pathlib import Path

HERE=Path(__file__).resolve().parent
ROOT=HERE.parent.parent if HERE.parent.name=='tools' else Path('/Volumes/work/Projects/Server/miao-travel-server')
HOST='43.139.80.86'
KEY=Path.home()/'.ssh/id_ed25519_miao_travel_test'
KNOWN=Path.home()/'Library/Application Support/MiaoTestBackup/known_hosts'
PIN='SHA256:SAOocLXUhh/uNhOBF8+WoiT+lWgsYCaX1liBQ5a2wrQ'
FILES=('package.json','package-lock.json','tsconfig.json','tsconfig.build.json')
os.environ['PATH']='/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/bin:/usr/local/bin:'+os.environ['PATH']
os.umask(0o077)

def ship(s):
    return s in FILES or bool(re.fullmatch(r'src/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ts',s))

def inputs(root):
    paths=[]
    for folder in ['src','test','scripts']:
        directory=root/folder
        if directory.is_symlink():raise ValueError('禁止符号链接 '+folder)
        for p in sorted(directory.rglob('*')):
            if p.is_symlink():raise ValueError('禁止符号链接 '+str(p))
            if not p.is_file() or p.name=='.DS_Store':continue
            s=p.relative_to(root).as_posix()
            if folder=='src' and not ship(s):raise ValueError('未审核的源码类型 '+s)
            if ship(s) or p.suffix in ('.ts','.sql'):paths.append(s)
    return paths+list(FILES)+['eslint.config.js']

def source_version():
    files={name:hashlib.sha256((ROOT/name).read_bytes()).hexdigest()
           for name in inputs(ROOT) if ship(name)}
    files['Dockerfile']=hashlib.sha256((HERE/'Dockerfile').read_bytes()).hexdigest()
    return 'rc-'+hashlib.sha256(json.dumps(files,sort_keys=True).encode()).hexdigest()[:16]

def local(stage):
    def git(*args):
        return sp.check_output(['git',*args],cwd=ROOT,text=True).strip()
    if git('branch','--show-current')!='dev':raise ValueError('只允许原后端 dev 工作区')
    head=git('rev-parse','HEAD')
    print('当前 dev 基线',head,'。工作区未提交的源码也会参与本次检查。',flush=True)
    print(git('status','--short','--','src',*FILES),flush=True)
    with tempfile.TemporaryDirectory(prefix='miao-check-') as work:
        dst=Path(work)
        files={}
        for name in inputs(ROOT):
            p=ROOT/name
            if not p.is_file() or p.is_symlink():raise ValueError('无效文件 '+name)
            data=p.read_bytes()
            if ship(name):
                if re.search(rb'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|AKID[A-Za-z0-9]{30,}',data):
                    raise ValueError('源码可能含密钥 '+name)
                files[name]=data
            (dst/name).parent.mkdir(parents=True,exist_ok=True)
            (dst/name).write_bytes(data)
        if json.loads(files['package.json'])['name']!='miao-travel-server':raise ValueError('项目不匹配')
        env={k:os.environ[k] for k in ['HOME','PATH','TMPDIR','LANG','USER'] if k in os.environ}
        env['REQUIRE_PG_TEST']='1'
        for args in [['ci','--ignore-scripts','--prefer-offline','--no-audit','--no-fund'],
                     ['run','typecheck'],['run','lint'],['run','build'],['test']]:
            print('检查 npm',' '.join(args),flush=True)
            sp.run(['npm',*args],cwd=dst,env=env,check=True,timeout=600)
        if any((dst/k).read_bytes()!=v for k,v in files.items()):
            raise ValueError('检查期间构建输入发生变化')
        print('检查通过。上传范围仅限 src 下的 TypeScript 与 4 份构建清单，共',len(files),'个文件。',flush=True)
        if not stage:return
        buf=io.BytesIO()
        with tarfile.open(fileobj=buf,mode='w:gz') as tf:
            for name,data in sorted(files.items()):
                info=tarfile.TarInfo(name)
                info.size=len(data)
                info.mode=0o644
                tf.addfile(info,io.BytesIO(data))
        remote(['prepare',head],buf.getvalue())

def remote(args,data=None):
    if not re.fullmatch(r'(status|history|backup|health|prepare [0-9a-f]{40}|deploy rc-[0-9a-f]{16}|rollback (dev-5c8099a4a2b8|rc-[0-9a-f]{16}))',' '.join(args)):
        raise ValueError('用法：status | history | backup | health | check | prepare | deploy rc-版本号 | rollback 上一版编号')
    keys=sp.check_output(['/usr/bin/ssh-keygen','-lf',KNOWN],text=True).splitlines()
    if len(keys)!=1 or keys[0].split()[1]!=PIN:raise ValueError('SSH 主机指纹不符')
    ssh=['/usr/bin/ssh','-T','-F','/dev/null','-o','IdentitiesOnly=yes','-o','BatchMode=yes',
         '-o','ConnectTimeout=12','-o','ServerAliveInterval=12','-o','ServerAliveCountMax=5',
         '-o','StrictHostKeyChecking=yes','-o','HostKeyAlgorithms=ssh-ed25519',
         '-o','UserKnownHostsFile="'+str(KNOWN)+'"','-i',str(KEY),'ubuntu@'+HOST]
    cmd=['sudo','-n']
    if args[0] in ('deploy','rollback'):
        cmd+=['systemd-run','--quiet','--wait','--collect','--unit=miao-publish','--property=Type=exec']
    cmd+=['/usr/local/sbin/miao-release',*args]
    result=sp.run(ssh+cmd,input=data or b'')
    if args[0] in ('deploy','rollback'):
        print('切换任务由服务器独立执行。若 SSH 中断，请先查看 status 与 history。',flush=True)
        remote(['status'])
    result.check_returncode()

def main(args):
    if not args:args=['status']
    if args in (['check'],['prepare']):
        local(args==['prepare'])
    elif args[0] in ('deploy','rollback'):
        if len(args)!=2:raise ValueError('必须指定状态页列出的目标版本')
        if args[0]=='deploy':
            branch=sp.check_output(['git','branch','--show-current'],cwd=ROOT,text=True).strip()
            if branch!='dev' or source_version()!=args[1]:
                raise ValueError('候选版本与当前 dev 源码不一致，请重新执行选项 3')
        print('目标：广州 miao-test 游戏 API。切换时可能短暂断开。数据库和管理后台不切换。')
        if input('再次输入目标版本号确认，直接回车取消：').strip()!=args[1]:sys.exit('已取消')
        remote(args)
    else:remote(args)

if __name__=='__main__':
    try:main(sys.argv[1:])
    except (OSError,ValueError,sp.SubprocessError) as e:sys.exit('未完成：'+str(e))
