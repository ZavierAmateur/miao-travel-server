import tempfile,unittest
from pathlib import Path
import miao,release

class ReleaseTests(unittest.TestCase):
    def test_input(self):
        self.assertTrue(miao.ship('src/db/pg/database.ts'))
        for f in ['src/../account.ts','.env','src/.env','src/bak/test.pem','scripts/test-console.sql','src/.local.ts','node_modules/x.ts','src/file.ts.bak','src//a.ts']:
            self.assertFalse(miao.ship(f),f)
            self.assertFalse(release.ship(f),f)
    def test_bad_image(self):
        for s in ['prod','dev-be5c64644598','latest','rc-1234','rc-123456789abcd;','rc-123456789abcdef0/../../q']:
            with self.assertRaises(ValueError): release.tag(s)
    def test_switch(self):
        for fail in (True,False):
            calls=[]
            def apply(tag):
                calls.append(tag)
                if fail and tag=='new': raise RuntimeError('not healthy')
            if fail:
                with self.assertRaises(RuntimeError):release.switch('old','new',apply)
                self.assertEqual(calls,['new','old'])
            else:
                release.switch('old','new',apply)
                self.assertEqual(calls,['new'])
    def test_sources(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            (root/'src').mkdir()
            (root/'src/a.ts').symlink_to('/etc/hosts')
            with self.assertRaises(ValueError):miao.inputs(root)
    def test_api_config(self):
        src=(Path(__file__).parent/'compose.baseline.yaml').read_text()
        self.assertEqual(release.config_tag(src),'dev-5c8099a4a2b8')
        for change in [src.replace('test_import','production'),src.replace('ADMIN_ENABLED: "false"','ADMIN_ENABLED: "true"'),src.replace('127.0.0.1:3102','0.0.0.0:3102')]:
            with self.assertRaises(ValueError):release.config_tag(change)

class TestActivation(unittest.TestCase):
    old=release.INITIAL
    new='rc-123456789abcdef0'
    def setUp(self):
        from unittest.mock import patch
        from contextlib import ExitStack
        stack=ExitStack()
        self.addCleanup(stack.close)
        root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
        for key,val in [('BASE',root),('STATE',root/'state.json'),('CFG',root/'api.yaml')]:
            stack.enter_context(patch.object(release,key,val))
        self.baseline=(Path(__file__).parent/'compose.baseline.yaml').read_text()
        release.CFG.write_text(self.baseline)
        self.state=dict(active=self.old,previous=None,candidate=self.new,tested_against=self.old,images={self.old:'a',self.new:'b'})
        release.save(self.state)
        self.website=stack.enter_context(patch.object(release,'website'))
        self.backup=stack.enter_context(patch.object(release,'backup'))
        stack.enter_context(patch.object(release,'db_id',return_value='same-db'))
        stack.enter_context(patch.object(release,'image_id',side_effect=self.state['images'].__getitem__))
        self.applied=stack.enter_context(patch.object(release,'apply'))
    def test_deploy_then_manual_rollback(self):
        import json
        release.activate(self.state,self.new,'deploy')
        self.backup.assert_called_once()
        state=json.loads(release.STATE.read_text())
        self.assertEqual((state['active'],state['previous']),(self.new,self.old))
        self.assertEqual(release.config_tag(release.CFG.read_text()),self.new)
        release.activate(state,self.old,'rollback')
        self.assertEqual(release.CFG.read_text(),self.baseline)
        self.assertEqual(json.loads(release.STATE.read_text())['active'],self.old)
    def test_website_failure_restores_configuration(self):
        import json
        self.website.side_effect=[None,ValueError('https'),None]
        with self.assertRaises(ValueError):release.activate(self.state,self.new,'deploy')
        self.assertEqual(self.applied.call_count,2)
        self.assertEqual(release.CFG.read_text(),self.baseline)
        self.assertEqual(json.loads(release.STATE.read_text()),self.state)
    def test_backup_failed_blocks_change(self):
        self.backup.side_effect=RuntimeError('backup')
        with self.assertRaises(RuntimeError):release.activate(self.state,self.new,'deploy')
        self.applied.assert_not_called()
        self.assertEqual(release.CFG.read_text(),self.baseline)
    def test_unapproved_versions(self):
        for action,version in [('rollback',self.new),('deploy','rc-aabbccddeeff0000')]:
            with self.assertRaises(ValueError):release.activate(self.state,version,action)
        self.applied.assert_not_called()

class OperatorTests(unittest.TestCase):
    def test_changed_sources_cannot_promote_old_candidate(self):
        from unittest.mock import patch
        with patch.object(miao,'remote') as remote,patch.object(miao,'source_version',return_value='rc-abcdef0123456789'),patch.object(miao.sp,'check_output',return_value='dev'):
            with self.assertRaises(ValueError):miao.main(['deploy','rc-0123456789abcdef'])
            remote.assert_not_called()
    def test_no_mutating_server_commands_on_other_branch(self):
        from unittest.mock import patch
        with patch.object(miao,'remote') as remote,patch.object(miao.sp,'check_output',return_value='main'):
            for args in [['deploy','rc-0123456789abcdef'],['prepare']]:
                with self.assertRaises(ValueError):miao.main(args)
            remote.assert_not_called()
    def test_cancel(self):
        from unittest.mock import patch
        with patch.object(miao,'remote') as remote,patch('builtins.input',return_value=''):
            with self.assertRaises(SystemExit):miao.main(['rollback',release.INITIAL])
            remote.assert_not_called()
