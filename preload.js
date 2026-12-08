'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const service = require('./src/screenlogic-service');

// Discovery and the controller connection run here, in the renderer process,
// which is the path that finds local controllers on macOS. The page itself
// has no Node access (contextIsolation on, nodeIntegration off): it gets only
// the functions below, the ones renderer.js uses. Each wrapper passes exactly
// the arguments it names.
contextBridge.exposeInMainWorld('screenlogic', {
  discover: (searchTimeMs) => service.findLocalUnits(searchTimeMs),
  initUnit: (unit) => service.initWithUnit(unit),
  connect: () => service.connect(),
  addClient: () => service.addClient(),
  getEquipmentConfiguration: (senderId) => service.getEquipmentConfiguration(senderId),
  getControllerConfig: (senderId) => service.getControllerConfig(senderId),
  getEquipmentState: (senderId) => service.getEquipmentState(senderId),
  getPumpStatus: (pumpId, senderId) => service.getPumpStatus(pumpId, senderId),
  setCircuitState: (circuitId, state, senderId) => service.setCircuitState(circuitId, state, senderId),
  cancelDelay: (senderId) => service.cancelDelay(senderId),
  setSetPoint: (bodyIndex, temperature, senderId) => service.setSetPoint(bodyIndex, temperature, senderId),
  setHeatMode: (bodyIndex, heatMode, senderId) => service.setHeatMode(bodyIndex, heatMode, senderId),
  sendLightCommand: (command, senderId) => service.sendLightCommand(command, senderId),
  onEquipmentStateUpdate: (callback) => {
    const listener = (state) => callback(state);
    service.subscribeEquipmentState(listener);
    return () => service.unsubscribeEquipmentState(listener);
  },
  listSchedules: () => service.listSchedules(),
  saveSchedule: (schedule, isBody) => service.saveSchedule(schedule, isBody),
  createSchedule: (schedule, isBody) => service.createSchedule(schedule, isBody),
  deleteSchedule: (id, runOnce) => service.deleteSchedule(id, runOnce),
  onSchedulesChanged: (callback) => {
    const listener = () => callback();
    service.subscribeSchedulesChanged(listener);
    return () => service.unsubscribeSchedulesChanged(listener);
  },
});

// main.js asks for this before the window closes; it waits for the reply (up
// to a timeout) so the controller connection is closed cleanly.
ipcRenderer.on('screenlogic:shutdown', async () => {
  try {
    await service.shutdown();
  } catch (err) {
    console.error('ScreenLogic shutdown failed:', err);
  } finally {
    ipcRenderer.send('screenlogic:shutdown-complete');
  }
});
