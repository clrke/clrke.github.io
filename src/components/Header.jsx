import { RESUME_URL } from '../lib/resume'

function Header() {
  return (
    <header className="header">
      <div className="header-content">
        <a href="#" className="header-logo">
          clrke
        </a>
        <nav className="header-nav" aria-label="Main navigation">
          <a href="#about">about</a>
          <a href="#experience">experience</a>
          <a href="#projects">projects</a>
          <a href="#contact">contact</a>
          <a href={RESUME_URL} target="_blank" rel="noopener noreferrer">
            resume
          </a>
        </nav>
      </div>
    </header>
  )
}

export default Header
