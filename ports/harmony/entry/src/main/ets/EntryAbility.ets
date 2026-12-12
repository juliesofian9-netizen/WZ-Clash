import {UIAbility,Want} from '@kit.AbilityKit'
import {window} from '@kit.ArkUI'
import {webview} from '@kit.ArkWeb'
export default class EntryAbility extends UIAbility {
  onCreate(want:Want):void {
    webview.WebviewController.initializeWebEngine()
    AppStorage.setOrCreate('wzLink',want.uri??'')
  }
  onNewWant(want:Want):void {AppStorage.setOrCreate('wzLink',want.uri??'')}
  onWindowStageCreate(stage:window.WindowStage):void {stage.loadContent('pages/Index')}
}
