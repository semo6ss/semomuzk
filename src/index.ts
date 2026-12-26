import * as xb from 'xrblocks';
import { SpatialCoreScene } from './scene/SpatialCoreScene.ts';
import { OverlayHUD } from './ui/OverlayHUD.ts';

document.addEventListener('DOMContentLoaded', () => {
  const spatialScene = new SpatialCoreScene();
  xb.add(spatialScene);

  const options = new xb.Options();
  options.formFactor = 'auto';
  void xb.init(options).then(() => {
    new OverlayHUD(spatialScene);
  });
});
