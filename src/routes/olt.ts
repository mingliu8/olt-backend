import express from 'express';
import { telnetManager } from '../olt/telnetManager.js';
import type { OLTConnection } from '../olt/telnetManager.js';

const router = express.Router();
const activeConnections: Map<string, OLTConnection> = new Map();

router.post('/connect', async (req, res) => {
  try {
    const { host, port, username, password } = req.body;
    if (!host || !username || !password) {
      return res.status(400).json({ success: false, error: '缺少必要参数' });
    }
    const connection = await telnetManager.connect({ host, port: port || 23, username, password });
    activeConnections.set(connection.id, connection);
    res.json({ success: true, data: { connectionId: connection.id, host: connection.host } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/disconnect', async (req, res) => {
  try {
    const { connectionId } = req.body;
    const connection = activeConnections.get(connectionId);
    if (!connection) return res.status(404).json({ success: false, error: '连接不存在' });
    await telnetManager.disconnect(connection);
    activeConnections.delete(connectionId);
    res.json({ success: true, message: '已断开连接' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/unregistered', async (req, res) => {
  try {
    const { connectionId } = req.query;
    const connection = activeConnections.get(connectionId as string);
    if (!connection) return res.status(404).json({ success: false, error: '连接不存在' });
    const onts = await telnetManager.getUnregisteredONTs(connection);
    res.json({ success: true, data: onts, count: onts.length });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/register', async (req, res) => {
  try {
    const { connectionId, frame, slot, port, sn, ontId, lineProfileId, srvProfileId } = req.body;
    const connection = activeConnections.get(connectionId);
    if (!connection) return res.status(404).json({ success: false, error: '连接不存在' });
    const result = await telnetManager.registerONT(connection, { frame, slot, port, sn, ontId, lineProfileId, srvProfileId });
    res.json({ success: true, message: '注册成功', data: result });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/optical-info', async (req, res) => {
  try {
    const { connectionId, frame, slot, port, ontId } = req.query;
    const connection = activeConnections.get(connectionId as string);
    if (!connection) return res.status(404).json({ success: false, error: '连接不存在' });
    const info = await telnetManager.getOntOpticalInfo(connection, { frame, slot, port, ontId } as any);
    res.json({ success: true, data: info });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/optical-info-all', async (req, res) => {
  try {
    const { connectionId, frame, slot, port } = req.query;
    const connection = activeConnections.get(connectionId as string);
    if (!connection) return res.status(404).json({ success: false, error: '连接不存在' });
    const infos = await telnetManager.getAllOntOpticalInfo(connection, { frame, slot, port } as any);
    res.json({ success: true, data: infos, count: infos.length });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/status', (req, res) => {
  const { connectionId } = req.query;
  if (connectionId) {
    const connection = activeConnections.get(connectionId as string);
    return res.json({ success: true, data: connection ? { connected: connection.connected, loggedIn: connection.loggedIn } : { connected: false } });
  }
  res.json({ success: true, data: Array.from(activeConnections.values()).map(c => ({ id: c.id, host: c.host, connected: c.connected })) });
});

export default router;