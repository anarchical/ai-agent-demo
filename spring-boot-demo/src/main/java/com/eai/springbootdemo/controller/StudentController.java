package com.eai.springbootdemo.controller;

import com.eai.springbootdemo.entity.Student;
import com.eai.springbootdemo.repository.StudentRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@Slf4j
@RestController
@RequestMapping("/api/students")
public class StudentController {

    private final StudentRepository studentRepository;

    public StudentController(StudentRepository studentRepository) {
        this.studentRepository = studentRepository;
    }

    @PostMapping
    public Student create(@RequestBody Student student) {
        Student saved = studentRepository.save(student);
        log.info("录入学生信息成功: id={}, name={}", saved.getId(), saved.getName());
        return saved;
    }

    @GetMapping
    public List<Student> list() {
        return studentRepository.findAll();
    }
}
