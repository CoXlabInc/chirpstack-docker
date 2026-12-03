const mqtt = require('mqtt');
const config = require('./config');
const logger = require('./logger');

// While IOTOWN is not connected, the dropped count is logged at the first drop and then every this many
const DROP_LOG_EVERY = 1000;

class IotownClient {
  constructor() {
    this.client = null;
    this.connected = false;
    // Messages dropped since IOTOWN was last connected; reported when it connects again
    this.droppedCount = 0;
    this.onMessageCallback = null;
  }

  // config.yml iotown.mqtt keys that are empty; IOTOWN cannot be logged in to without all of them
  missingSettings() {
    return ['host', 'username', 'password'].filter((key) => !config.iotown[key]);
  }

  isConfigured() {
    return this.missingSettings().length === 0;
  }

  connect() {
    // Without a full login IOTOWN is skipped and the rest keeps running (ChirpStack, web UI), so the
    // settings can be entered on the web UI; saving them there calls bridge.reconnect(), which connects.
    // Uplinks are dropped meanwhile, as during an outage.
    const missing = this.missingSettings();
    if (missing.length > 0) {
      this.client = null;
      this.connected = false;
      logger.warn(`IOTOWN MQTT settings missing: ${missing.join(', ')}. Not connecting to IOTOWN until they are saved on the Connection page (or in config.yml).`);
      return this;
    }

    const url = `${config.iotown.protocol}://${config.iotown.host}:${config.iotown.port}`;

    const options = {
      clientId: `${config.clientIdPrefix}-iotown-${Date.now()}`,
      clean: true,
      reconnectPeriod: config.reconnectInterval,
      connectTimeout: 30000,
      // TLS authentication
      username: config.iotown.username,
      password: config.iotown.password,
      // Ignore certificate validation
      rejectUnauthorized: config.iotown.rejectUnauthorized
    };

    logger.info(`Connecting to IOTOWN MQTT: ${url}`);
    logger.debug(`TLS rejectUnauthorized: ${config.iotown.rejectUnauthorized}`);

    // Until the new client's 'connect' event messages are dropped (after reconnect() the flag would still
    // be the old client's, and mqtt.js keeps whatever it is given while it cannot connect)
    this.connected = false;
    const client = mqtt.connect(url, options);
    this.client = client;

    client.on('connect', () => {
      logger.info('Connected to IOTOWN MQTT broker');
      this.connected = true;
      if (this.droppedCount > 0) {
        logger.warn(`Dropped ${this.droppedCount} message(s) while IOTOWN was not connected`);
        this.droppedCount = 0;
      }
      this.subscribe();
    });

    client.on('reconnect', () => {
      logger.warn('Reconnecting to IOTOWN MQTT broker...');
      this.connected = false;
    });

    client.on('error', (error) => {
      logger.error('IOTOWN MQTT error:', error.message);
    });

    // A client replaced by reconnect() may still report closing; it must not reset the new state
    client.on('close', () => {
      logger.warn('IOTOWN MQTT connection closed');
      if (this.client === client) {
        this.connected = false;
      }
    });

    client.on('offline', () => {
      logger.warn('IOTOWN MQTT client offline');
      if (this.client === client) {
        this.connected = false;
      }
    });

    client.on('message', (topic, message) => {
      if (this.onMessageCallback) {
        this.onMessageCallback(topic, message);
      }
    });

    return this;
  }

  subscribe() {
    const topic = config.iotown.subscribeTopic;

    this.client.subscribe(topic, { qos: 1 }, (err, granted) => {
      if (err) {
        logger.error('IOTOWN subscription error:', err.message);
        return;
      }
      granted.forEach((g) => {
        logger.info(`Subscribed to IOTOWN topic: ${g.topic}`);
      });
    });
  }

  onMessage(callback) {
    this.onMessageCallback = callback;
  }

  // Messages are not kept while IOTOWN is not connected: they are dropped and counted. A backlog sent
  // after an outage would mostly be dropped by IOTOWN anyway, as it takes 60 messages per device per minute.
  // Returns whether the message was handed to the MQTT client.
  publish(topic, message, options = { qos: 1 }) {
    if (!this.connected) {
      this.droppedCount += 1;
      if (this.droppedCount === 1 || this.droppedCount % DROP_LOG_EVERY === 0) {
        logger.warn(`IOTOWN not connected, dropped ${this.droppedCount} message(s) so far`);
      }
      logger.debug(`Dropped message for topic: ${topic} (IOTOWN not connected)`);
      return false;
    }
    this.client.publish(topic, message, options, (err) => {
      if (err) {
        logger.error(`Failed to publish to ${topic}:`, err.message);
      } else {
        logger.debug(`Published to IOTOWN topic: ${topic}`);
      }
    });
    return true;
  }

  disconnect() {
    if (this.client) {
      this.client.end();
      logger.info('Disconnected from IOTOWN MQTT');
    }
  }
}

module.exports = IotownClient;
