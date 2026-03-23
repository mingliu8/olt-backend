import * as net from 'net';
import { EventEmitter } from 'events';

export interface OLTConnection {
  id: string; host: string; port: number; username: string; password: string;
  socket: net.Socket | null; connected: boolean; loggedIn: boolean; buffer: string;
}

export interface UnregisteredONT {
  frame: string; slot: string; port: string; ontId: string; sn: string;
  password: string; equipmentId: string; lastMatchTime: string;
}

export interface OntOpticalInfo {
  frame: string; slot: string; port: string; ontId: string;
  receivePower: string; transmitPower: string; opticalPower: string;
}

export interface OLTConnectionOptions {
  host: string; port?: number; username: string; password: string;
}

class TelnetManager extends EventEmitter {
  private connections: Map<string, OLTConnection> = new Map();
  private connectionId: number = 0;

  async connect(options: OLTConnectionOptions): Promise<OLTConnection> {
    const id = `olt_${++this.connectionId}`;
    const { host, port = 23, username, password } = options;

    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      const connection: OLTConnection = {
        id, host, port, username, password, socket,
        connected: false, loggedIn: false, buffer: '',
      };

      let timeout = setTimeout(() => { socket.destroy(); reject(new Error('连接超时')); }, 30000);

      socket.on('error', (err) => {
        clearTimeout(timeout);
        connection.connected = false;
        this.emit('error', { id, error: err.message });
      });

      socket.on('close', () => {
        connection.connected = false;
        connection.loggedIn = false;
        this.connections.delete(id);
        this.emit('disconnect', { id });
      });

      socket.connect(port, host, async () => {
        clearTimeout(timeout);
        connection.connected = true;
        this.connections.set(id, connection);
        console.log(`[OLT] 已连接到 ${host}:${port}`);
        try {
          await this.waitForPrompt(connection, 'Username:', 10000);
          await this.sendCommand(connection, username);
          await this.waitForPrompt(connection, 'Password:', 10000);
          await this.sendCommand(connection, password);
          await this.waitForPrompt(connection, ['>', '#'], 10000);
          connection.loggedIn = true;
          console.log(`[OLT] 登录成功: ${host}`);
          resolve(connection);
        } catch (err) { socket.destroy(); reject(err); }
      });
    });
  }

  private async waitForPrompt(connection: OLTConnection, prompts: string | string[], timeout: number = 30000): Promise<string> {
    return new Promise((resolve, reject) => {
      const promptList = Array.isArray(prompts) ? prompts : [prompts];
      let buffer = '';
      const timer = setTimeout(() => { cleanup(); reject(new Error('等待提示符超时')); }, timeout);

      const onData = (data: Buffer) => {
        buffer += data.toString();
        for (const prompt of promptList) {
          if (buffer.includes(prompt)) { cleanup(); resolve(buffer); return; }
        }
      };

      const cleanup = () => { clearTimeout(timer); connection.socket?.off('data', onData); };
      connection.socket?.on('data', onData);
    });
  }

  private async sendCommand(connection: OLTConnection, command: string): Promise<void> {
    if (!connection.socket || !connection.connected) throw new Error('连接未建立');
    return new Promise((resolve) => { connection.socket!.write(command + '\r\n', () => resolve()); });
  }

  async executeCommand(connection: OLTConnection, command: string, timeout: number = 30000): Promise<string> {
    if (!connection.socket || !connection.connected) throw new Error('连接未建立');
    return new Promise((resolve) => {
      let buffer = '';
      let morePrompt = false;
      const timer = setTimeout(() => { cleanup(); resolve(buffer); }, timeout);

      const onData = (data: Buffer) => {
        const text = data.toString();
        buffer += text;
        const lines = buffer.split('\n');
        const lastLine = lines[lines.length - 1].trim();
        if (buffer.includes('---- More') || buffer.includes('----More')) {
          morePrompt = true;
          connection.socket?.write(' ');
          buffer = buffer.replace(/----\s*More.*$/gm, '');
        }
        if (!morePrompt && (lastLine.endsWith('>') || lastLine.endsWith('#'))) {
          cleanup();
          resolve(lines.slice(0, -1).join('\n').trim());
        }
      };

      const cleanup = () => { clearTimeout(timer); connection.socket?.off('data', onData); };
      connection.socket?.on('data', onData);
      connection.socket?.write(command + '\r\n');
    });
  }

  async enableMode(connection: OLTConnection): Promise<void> {
    await this.executeCommand(connection, 'enable');
  }

  async configMode(connection: OLTConnection): Promise<void> {
    await this.executeCommand(connection, 'config');
  }

  async getUnregisteredONTs(connection: OLTConnection): Promise<UnregisteredONT[]> {
    await this.enableMode(connection);
    const result = await this.executeCommand(connection, 'display ont autofind all', 60000);
    return this.parseAutofindOutput(result);
  }

  private parseAutofindOutput(output: string): UnregisteredONT[] {
    const onts: UnregisteredONT[] = [];
    const blocks = output.split(/Number\s*:/i);
    for (const block of blocks) {
      if (!block.trim()) continue;
      const ont: Partial<UnregisteredONT> = {};
      const fspMatch = block.match(/F\/S\/P\s*:\s*(\d+)\/(\d+)\/(\d+)/i);
      if (fspMatch) { ont.frame = fspMatch[1]; ont.slot = fspMatch[2]; ont.port = fspMatch[3]; }
      const snMatch = block.match(/Ont SN\s*:\s*(\S+)/i);
      if (snMatch) ont.sn = snMatch[1];
      const pwdMatch = block.match(/Password\s*:\s*(\S+)/i);
      if (pwdMatch) ont.password = pwdMatch[1];
      const equipMatch = block.match(/Equipment ID\s*:\s*(.+)/i);
      if (equipMatch) ont.equipmentId = equipMatch[1].trim();
      const timeMatch = block.match(/Last match time\s*:\s*(.+)/i);
      if (timeMatch) ont.lastMatchTime = timeMatch[1].trim();
      const ontIdMatch = block.match(/Ont ID\s*:\s*(\d+)/i);
      if (ontIdMatch) ont.ontId = ontIdMatch[1];
      if (ont.sn && ont.frame && ont.slot && ont.port) onts.push(ont as UnregisteredONT);
    }
    return onts;
  }

  async registerONT(connection: OLTConnection, params: {
    frame: string; slot: string; port: string; sn: string; ontId: number;
    lineProfileId?: number; srvProfileId?: number;
  }): Promise<string> {
    const { frame, slot, port, sn, ontId, lineProfileId = 1, srvProfileId = 1 } = params;
    await this.configMode(connection);
    await this.executeCommand(connection, `interface gpon ${frame}/${slot}`);
    const command = `ont add ${port} ${ontId} sn-auth "${sn}" omci ont-lineprofile-id ${lineProfileId} ont-srvprofile-id ${srvProfileId}`;
    return await this.executeCommand(connection, command);
  }

  async getOntOpticalInfo(connection: OLTConnection, params: { frame: string; slot: string; port: string; ontId: string; }): Promise<OntOpticalInfo> {
    const { frame, slot, port, ontId } = params;
    await this.enableMode(connection);
    const result = await this.executeCommand(connection, `display ont optical-info ${frame}/${slot}/${port} ${ontId}`, 30000);
    const info: OntOpticalInfo = { frame, slot, port, ontId, receivePower: '-', transmitPower: '-', opticalPower: '-' };
    const rxMatch = result.match(/Receive\s*power\s*\(.*?\)\s*:\s*([\d.\-]+)/i);
    if (rxMatch) info.receivePower = rxMatch[1];
    const txMatch = result.match(/Transmit\s*power\s*\(.*?\)\s*:\s*([\d.\-]+)/i);
    if (txMatch) info.transmitPower = txMatch[1];
    if (info.receivePower !== '-') info.opticalPower = Math.abs(parseFloat(info.receivePower)).toFixed(2);
    return info;
  }

  async getAllOntOpticalInfo(connection: OLTConnection, params: { frame: string; slot: string; port: string; }): Promise<OntOpticalInfo[]> {
    const { frame, slot, port } = params;
    await this.enableMode(connection);
    await this.executeCommand(connection, `interface gpon ${frame}/${slot}`);
    const result = await this.executeCommand(connection, `display ont optical-info all`, 60000);
    const infos: OntOpticalInfo[] = [];
    for (const line of result.split('\n')) {
      const match = line.match(/\s*(\d+)\/\s*(\d+)\/\s*(\d+)\s+(\d+)\s+([\d.\-]+)\s+([\d.\-]+)/);
      if (match) {
        infos.push({
          frame: match[1], slot: match[2], port: match[3], ontId: match[4],
          receivePower: match[5], transmitPower: match[6],
          opticalPower: Math.abs(parseFloat(match[5])).toFixed(2)
        });
      }
    }
    return infos;
  }

  async disconnect(connection: OLTConnection): Promise<void> {
    if (connection.socket) {
      connection.socket.end();
      connection.socket.destroy();
      this.connections.delete(connection.id);
    }
  }

  getConnection(id: string): OLTConnection | undefined {
    return this.connections.get(id);
  }
}

export const telnetManager = new TelnetManager();