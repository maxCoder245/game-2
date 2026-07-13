import * as THREE from 'https://unpkg.com/three@0.160.0/build/three.module.js';
import { Midi } from 'https://cdn.jsdelivr.net/npm/@tonejs/midi@2.0.28/+esm';

// ==========================================
// GAME CONSTANTS & SETTINGS
// ==========================================
const NOTE_GROUPS = {
    KICK: [36],           // Shoot
    SNARE: [38],          // Jump
    OPEN_HH: [46],        // Shift Left
    CLOSED_HH: [42, 44, 26] // Shift Right
};

const SCROLL_SPEED = 30; // Units per second
const HIT_WINDOW = 0.2;  // The |t_hit - t_target| <= 0.2s window
const LANE_WIDTH = 4;
const STRIKE_ZONE_Z = 0;
const SPAWN_Z = -80;

// Game State
let isPlaying = false;
let startTime = 0;
let health = 100;
let stats = { total: 0, hits: 0, misses: 0, delays: [] };
let activeNotes = []; // Objects scrolling down the highway
let lasers = [];      // Player projectiles

// ==========================================
// THREE.JS SETUP
// ==========================================
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x000000, 0.015);

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(0, 7, 12);
camera.lookAt(0, 0, -20);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.insertBefore(renderer.domElement, document.body.firstChild);
renderer.domElement.id = 'game-canvas';

// Lighting
const ambientLight = new THREE.AmbientLight(0xffffff, 0.3);
scene.add(ambientLight);
const dirLight = new THREE.DirectionalLight(0xffffff, 1);
dirLight.position.set(0, 20, 10);
scene.add(dirLight);

// ==========================================
// ENVIRONMENT & PLAYER
// ==========================================
// Highway
const gridHelper = new THREE.GridHelper(60, 60, 0x00ff88, 0x444444);
gridHelper.position.y = -0.5;
scene.add(gridHelper);

// Strike Zone Marker
const strikeZoneGeo = new THREE.PlaneGeometry(LANE_WIDTH * 3, 1);
const strikeZoneMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, side: THREE.DoubleSide });
const strikeZone = new THREE.Mesh(strikeZoneGeo, strikeZoneMat);
strikeZone.rotation.x = -Math.PI / 2;
strikeZone.position.set(0, -0.4, STRIKE_ZONE_Z);
scene.add(strikeZone);

// Player Hovercraft
const playerGroup = new THREE.Group();
playerGroup.position.set(0, 0, STRIKE_ZONE_Z);
scene.add(playerGroup);

const bodyGeo = new THREE.BoxGeometry(2, 1, 3);
const bodyMat = new THREE.MeshStandardMaterial({ color: 0x0088ff });
const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
playerGroup.add(bodyMesh);

// Player Movement State
let currentLane = 0; // -1 (left), 0 (center), 1 (right)
let isJumping = false;
let jumpTime = 0;

// ==========================================
// MIDI UPLOAD & PARSING
// ==========================================
document.getElementById('midi-upload').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    document.getElementById('upload-overlay').style.display = 'none';
    
    const arrayBuffer = await file.arrayBuffer();
    const midi = new Midi(arrayBuffer);
    
    parseMidiTrack(midi);
    startGame();
});

function parseMidiTrack(midi) {
    activeNotes = [];
    // Assuming Drum track is on Channel 10 (which is index 9, or Tone.js might group it)
    // We will aggregate all notes that match our drum map regardless of track to be safe
    midi.tracks.forEach(track => {
        track.notes.forEach(note => {
            let noteType = getNoteType(note.midi);
            if (noteType !== null) {
                createTargetNote(note.time, note.midi, noteType);
                stats.total++;
            }
        });
    });
    
    // Sort notes by time just in case
    activeNotes.sort((a, b) => a.time - b.time);
}

function getNoteType(midiNumber) {
    if (NOTE_GROUPS.KICK.includes(midiNumber)) return 'KICK';
    if (NOTE_GROUPS.SNARE.includes(midiNumber)) return 'SNARE';
    if (NOTE_GROUPS.OPEN_HH.includes(midiNumber)) return 'OPEN_HH';
    if (NOTE_GROUPS.CLOSED_HH.includes(midiNumber)) return 'CLOSED_HH';
    return null;
}

function createTargetNote(time, midiNumber, type) {
    const geo = new THREE.BoxGeometry(1.5, 0.5, 1);
    let color, lane;

    // Visual routing based on action
    switch(type) {
        case 'OPEN_HH': color = 0xffff00; lane = -1; break; // Left
        case 'CLOSED_HH': color = 0x00ff00; lane = 1; break;  // Right
        case 'KICK': color = 0xff0000; lane = 0; break;       // Center (Shoot)
        case 'SNARE': color = 0x00ffff; lane = currentLane; break; // Spawns in center mostly
    }

    // Default snare to center visually if static
    if (type === 'SNARE') lane = 0;

    const mat = new THREE.MeshStandardMaterial({ color: color, emissive: color, emissiveIntensity: 0.5 });
    const mesh = new THREE.Mesh(geo, mat);
    
    // Horizontal Timing Bar
    const barGeo = new THREE.BoxGeometry(LANE_WIDTH, 0.1, 0.1);
    const barMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const barMesh = new THREE.Mesh(barGeo, barMat);
    barMesh.position.y = 0.3;
    mesh.add(barMesh);

    // Initial position way off screen; will be updated in loop
    mesh.position.set(lane * LANE_WIDTH, 0, SPAWN_Z);
    scene.add(mesh);

    activeNotes.push({
        time: time,
        midiNumber: midiNumber,
        type: type,
        mesh: mesh,
        hit: false
    });
}

// ==========================================
// LIVE WEB MIDI INPUT
// ==========================================
if (navigator.requestMIDIAccess) {
    navigator.requestMIDIAccess().then(onMIDISuccess, onMIDIFailure);
} else {
    document.getElementById('midi-status').innerText = 'Web MIDI not supported';
}

function onMIDISuccess(midiAccess) {
    document.getElementById('midi-status').innerText = 'MIDI Connected';
    const inputs = midiAccess.inputs.values();
    for (let input = inputs.next(); input && !input.done; input = inputs.next()) {
        input.value.onmidimessage = handleMIDIMessage;
    }
    midiAccess.onstatechange = (e) => {
        document.getElementById('midi-status').innerText = `MIDI: ${e.port.name} ${e.port.state}`;
    };
}

function onMIDIFailure() {
    document.getElementById('midi-status').innerText = 'MIDI Access Failed';
}

function handleMIDIMessage(message) {
    if (!isPlaying) return;
    
    const [status, noteNumber, velocity] = message.data;
    const isNoteOn = (status & 0xF0) === 0x90 && velocity > 0;
    const channel = status & 0x0F;

    // Typically drum channels are 9 (Channel 10 1-indexed)
    // Accept all note-ons for robustness, filter by our mappings
    if (isNoteOn) {
        checkHit(noteNumber);
    }
}

// ==========================================
// HIT DETECTION & TIMING LOGIC
// ==========================================
function checkHit(playedNoteMidi) {
    let playedType = getNoteType(playedNoteMidi);
    if (!playedType) {
        // Unmapped note played (hit out of time/out of context) -> Register miss per specs
        takeDamage();
        return;
    }

    const currentTime = (performance.now() - startTime) / 1000;
    
    // Find earliest unhit note of matching type within the HIT_WINDOW
    // Timing logic: |t_hit - t_target| <= 0.2
    let targetIdx = activeNotes.findIndex(n => 
        n.type === playedType && 
        !n.hit &&
        Math.abs(n.time - currentTime) <= HIT_WINDOW
    );

    if (targetIdx !== -1) {
        // SUCCESSFUL HIT
        const target = activeNotes[targetIdx];
        target.hit = true;
        stats.hits++;
        
        // Delay logic: negative means hit early, positive means hit late
        const delayMs = (currentTime - target.time) * 1000;
        stats.delays.push(delayMs);

        // Visuals & Actions
        triggerAction(playedType);
        flashPlayer();
        
        // Remove mesh
        scene.remove(target.mesh);
        target.mesh.geometry.dispose();
        target.mesh.material.dispose();
        activeNotes.splice(targetIdx, 1);
    } else {
        // HIT OUT OF TIME
        takeDamage();
    }
}

function takeDamage() {
    stats.misses++;
    health -= 5;
    const bar = document.getElementById('health-bar');
    bar.style.width = Math.max(0, health) + '%';
    
    // Flash bar red
    bar.style.backgroundColor = '#ff0000';
    setTimeout(() => { if (health > 0) bar.style.backgroundColor = '#00ff88'; }, 200);

    if (health <= 0 && isPlaying) {
        endGame();
    }
}

// ==========================================
// PLAYER ACTIONS
// ==========================================
function triggerAction(type) {
    if (type === 'KICK') {
        shootLaser();
    } else if (type === 'SNARE') {
        if (!isJumping) {
            isJumping = true;
            jumpTime = performance.now();
        }
    } else if (type === 'OPEN_HH') {
        currentLane = Math.max(-1, currentLane - 1); // Move Left
    } else if (type === 'CLOSED_HH') {
        currentLane = Math.min(1, currentLane + 1);  // Move Right
    }
}

function shootLaser() {
    const laserGeo = new THREE.CylinderGeometry(0.1, 0.1, 2);
    laserGeo.rotateX(Math.PI / 2);
    const laserMat = new THREE.MeshBasicMaterial({ color: 0xff0000 });
    const laser = new THREE.Mesh(laserGeo, laserMat);
    laser.position.copy(playerGroup.position);
    scene.add(laser);
    lasers.push(laser);
}

function flashPlayer() {
    bodyMat.emissive.setHex(0xffffff);
    setTimeout(() => {
        bodyMat.emissive.setHex(0x000000);
    }, 100);
}

// ==========================================
// GAME LOOP & LOGIC
// ==========================================
function startGame() {
    health = 100;
    stats = { total: stats.total, hits: 0, misses: 0, delays: [] };
    isPlaying = true;
    startTime = performance.now();
    requestAnimationFrame(update);
}

function update(time) {
    if (!isPlaying) return;

    const currentTime = (time - startTime) / 1000;

    // 1. Update Scrolling Notes & Check Misses
    for (let i = activeNotes.length - 1; i >= 0; i--) {
        const note = activeNotes[i];
        
        // Z position = strike zone minus distance (time difference * speed)
        // If note.time > currentTime, it is negative Z (spawning).
        const zPos = STRIKE_ZONE_Z - ((note.time - currentTime) * SCROLL_SPEED);
        note.mesh.position.z = zPos;

        // If a parsed note passes the strike zone beyond the hit window (+0.2s)
        if (currentTime - note.time > HIT_WINDOW) {
            takeDamage(); // Miss!
            scene.remove(note.mesh);
            note.mesh.geometry.dispose();
            note.mesh.material.dispose();
            activeNotes.splice(i, 1);
        }
    }

    // 2. Animate Player Movement (Smooth lane transition)
    const targetX = currentLane * LANE_WIDTH;
    playerGroup.position.x += (targetX - playerGroup.position.x) * 0.2;

    // Animate Jump (Snare)
    if (isJumping) {
        const elapsed = (time - jumpTime) / 1000;
        const jumpDuration = 0.4; // 400ms jump
        if (elapsed < jumpDuration) {
            // Parabola: y = 4 * height * (t/d) * (1 - t/d)
            const progress = elapsed / jumpDuration;
            playerGroup.position.y = 4 * 3 * progress * (1 - progress); 
        } else {
            playerGroup.position.y = 0;
            isJumping = false;
        }
    }

    // 3. Move Lasers (Kick)
    for (let i = lasers.length - 1; i >= 0; i--) {
        lasers[i].position.z -= 1; // Fast speed forward
        if (lasers[i].position.z < SPAWN_Z) {
            scene.remove(lasers[i]);
            lasers[i].geometry.dispose();
            lasers[i].material.dispose();
            lasers.splice(i, 1);
        }
    }

    // 4. Check End Game (All notes passed)
    if (activeNotes.length === 0 && currentTime > 2) { // 2s buffer at start
        endGame();
        return; // Pause render loop
    }

    renderer.render(scene, camera);
    requestAnimationFrame(update);
}

function endGame() {
    isPlaying = false;
    
    // Calculate final statistics
    const acc = stats.total > 0 ? ((stats.hits / stats.total) * 100).toFixed(1) : 0;
    const avgDelay = stats.delays.length > 0 
        ? (stats.delays.reduce((a, b) => a + b, 0) / stats.delays.length).toFixed(1) 
        : 0;

    const delayStr = avgDelay > 0 ? `+${avgDelay}ms (Late)` : `${avgDelay}ms (Early)`;

    // Populate UI Modal
    document.getElementById('stat-total').innerText = stats.total;
    document.getElementById('stat-hits-misses').innerText = `${stats.hits} / ${stats.misses}`;
    document.getElementById('stat-acc').innerText = `${acc}%`;
    document.getElementById('stat-delay').innerText = delayStr;

    // Show Modal
    document.getElementById('end-modal').style.display = 'block';
}

// Window Resize Handling
window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});
