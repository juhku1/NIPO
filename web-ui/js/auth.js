// Simple password protection for dashboard
(function() {
    const CORRECT_PASSWORD = 'CHANGE_THIS_PASSWORD'; // ⚠️ IMPORTANT: Change this to your own secure password!
    const AUTH_KEY = 'nipo_auth_token';
    
    // Check if already authenticated
    const storedToken = localStorage.getItem(AUTH_KEY);
    const correctToken = btoa(CORRECT_PASSWORD); // Simple encoding
    
    if (storedToken === correctToken) {
        return; // Already authenticated
    }
    
    // Show password prompt
    function promptPassword() {
        const password = prompt('Anna salasana päästäksesi dashboardiin:');
        
        if (password === null) {
            // User cancelled
            document.body.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100vh;background:linear-gradient(135deg, #667eea 0%, #764ba2 100%);color:#fff;font-family:sans-serif;"><h1>🔒 Pääsy evätty</h1></div>';
            return;
        }
        
        if (password === CORRECT_PASSWORD) {
            // Correct password
            localStorage.setItem(AUTH_KEY, correctToken);
            location.reload();
        } else {
            // Wrong password
            alert('Väärä salasana! Yritä uudelleen.');
            promptPassword();
        }
    }
    
    promptPassword();
})();

// Function to change password (called from settings)
function changeUIPassword(newPassword) {
    if (!newPassword || newPassword.trim() === '') {
        return { success: false, error: 'Salasana ei voi olla tyhjä' };
    }
    
    if (newPassword.length < 4) {
        return { success: false, error: 'Salasanan on oltava vähintään 4 merkkiä' };
    }
    
    // Update localStorage token
    const newToken = btoa(newPassword);
    localStorage.setItem('nipo_auth_token', newToken);
    
    // Note: This only updates the browser's stored token.
    // The auth.js file itself needs to be updated manually or via ESP32 file system
    return { 
        success: true, 
        message: 'Salasana vaihdettu onnistuneesti selaimessa. Muista päivittää auth.js tiedosto ESP32:lla!',
        warning: 'Varoitus: Salasana on tallennettu vain tähän selaimeen. Jos tyhjennät selaimen tiedot tai käytät toista laitetta, tarvitset uuden salasanan.'
    };
}
