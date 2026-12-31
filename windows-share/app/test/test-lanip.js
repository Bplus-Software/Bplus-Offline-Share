'use strict';
// 1.0.51: the advertised address must be the one a paired phone can reach.
const assert = require('assert');
const { pickLanIp, inSubnet } = require('../src/lanip');

const nets = {
  'Ethernet': [{ family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0', internal: false }],
  'Wi-Fi': [{ family: 'IPv4', address: '172.20.10.5', netmask: '255.255.255.240', internal: false }],
  'Loopback': [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }]
};

// the paired phone decides the interface, whichever order Windows lists them in
assert.equal(pickLanIp(nets, ['172.20.10.3']), '172.20.10.5');
assert.equal(pickLanIp(nets, ['192.168.1.44']), '192.168.1.20');
// a phone on a subnet we are not on: unchanged old behaviour (first private)
assert.equal(pickLanIp(nets, ['10.9.9.9']), '192.168.1.20');
// no pairings yet: unchanged old behaviour
assert.equal(pickLanIp(nets, []), '192.168.1.20');
// junk is ignored, never adopted
assert.equal(pickLanIp(nets, ['?', '', null, '127.0.0.9', 'not-an-ip']), '192.168.1.20');
// netmask boundaries are respected: /28 ends at .14
assert.equal(inSubnet({ address: '172.20.10.5', netmask: '255.255.255.240' }, '172.20.10.3'), true);
assert.equal(inSubnet({ address: '172.20.10.5', netmask: '255.255.255.240' }, '172.20.10.30'), false);
// a machine with only a link-local address keeps the old result (loopback),
// so this build changes nothing there
assert.equal(pickLanIp({ 'Wi-Fi': [{ family: 'IPv4', address: '169.254.7.7', netmask: '255.255.0.0', internal: false }] }, []), '127.0.0.1');
// and nothing at all never throws
assert.equal(pickLanIp({}, []), '127.0.0.1');
console.log('lan address suite: paired phone picks the interface, old order kept as fallback');
